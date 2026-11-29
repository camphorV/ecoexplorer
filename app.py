import hmac
import io
import json
import math
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

from flask import Flask, abort, jsonify, redirect, render_template, request, send_file, session, url_for
from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
data_dir = Path(os.getenv("ECOEXPLORER_DATA_DIR", app.instance_path))
data_dir.mkdir(parents=True, exist_ok=True)
database = data_dir / "ecoexplorer.sqlite3"
app.config.update(
    MAX_CONTENT_LENGTH=8 * 1024 * 1024,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("ECOEXPLORER_HTTPS") == "1",
)
site_origin = os.getenv("ECOEXPLORER_SITE_URL", "").rstrip("/")
routing_key = os.getenv("OPENROUTESERVICE_API_KEY")
speeds = {"foot-walking": 4.5, "cycling-regular": 15}
example_start, example_end = [13.34383, 74.78588], [13.36976, 74.78574]
sample_routes = json.loads((Path(app.root_path) / "data" / "manipal-routes.json").read_text(encoding="utf-8"))


def connect():
    db = sqlite3.connect(database, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


with closing(connect()) as db, db:
    db.executescript("""
        CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS accounts (
            username TEXT PRIMARY KEY COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            coins INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS trips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL REFERENCES accounts(username),
            started_at INTEGER NOT NULL,
            finished_at INTEGER,
            photo BLOB
        );
        CREATE UNIQUE INDEX IF NOT EXISTS one_active_trip
            ON trips(username) WHERE finished_at IS NULL;
    """)
    db.execute("INSERT OR IGNORE INTO settings VALUES ('session_key', ?)", (secrets.token_hex(32),))
    app.secret_key = os.getenv("ECOEXPLORER_SECRET_KEY") or db.execute(
        "SELECT value FROM settings WHERE name = 'session_key'"
    ).fetchone()[0]


@app.context_processor
def template_context():
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return {"csrf_token": session["csrf"], "site_origin": site_origin, "username": session.get("username")}


@app.before_request
def check_csrf():
    if request.method == "POST":
        expected = session.get("csrf", "")
        supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token", "")
        if not expected or not hmac.compare_digest(expected.encode(), supplied.encode()):
            if request.is_json or request.headers.get("X-CSRF-Token"):
                return jsonify(error="Your session expired. Refresh the page and try again."), 403
            abort(403)


@app.errorhandler(413)
def too_large(_error):
    return jsonify(error="Choose a photo under 8 MB."), 413


@app.get("/")
def index():
    account = trip = None
    if username := session.get("username"):
        with closing(connect()) as db:
            account = db.execute("SELECT coins FROM accounts WHERE username = ?", (username,)).fetchone()
            trip = db.execute(
                """SELECT id, started_at, finished_at, photo IS NOT NULL AS has_photo
                   FROM trips WHERE username = ? ORDER BY finished_at IS NULL DESC, id DESC LIMIT 1""",
                (username,),
            ).fetchone()
        if account is None:
            session.clear()
    return render_template(
        "index.html", coins=account["coins"] if account else 0, trip=dict(trip) if trip else None,
        example={"start": example_start, "end": example_end, "routes": sample_routes},
    )


@app.route("/login", methods=["GET", "POST"])
@app.route("/signup", methods=["GET", "POST"], endpoint="signup")
def login():
    signup = request.endpoint == "signup"
    if session.get("username"):
        return redirect(url_for("index"))
    error = None
    name = ""
    if request.method == "POST":
        name = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{3,24}", name) or not 8 <= len(password) <= 128:
            error = "Use a 3 to 24 character username and a password with 8 to 128 characters."
        else:
            with closing(connect()) as db, db:
                if signup:
                    inserted = db.execute(
                        "INSERT OR IGNORE INTO accounts (username, password_hash) VALUES (?, ?)",
                        (name, generate_password_hash(password)),
                    )
                    if not inserted.rowcount:
                        error = "That username is taken. Try another or sign in."
                else:
                    account = db.execute(
                        "SELECT username, password_hash FROM accounts WHERE username = ?", (name,)
                    ).fetchone()
                    if account is None or not check_password_hash(account["password_hash"], password):
                        error = "Check your username and password and try again."
                    else:
                        name = account["username"]
        if error is None:
            session.clear()
            session["username"] = name
            return redirect(url_for("index", _anchor="planner"))
    return render_template("login.html", signup=signup, error=error, name=name), 400 if error else 200


@app.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("index"))


def valid_point(value):
    return (
        isinstance(value, list)
        and len(value) == 2
        and all(type(number) in (int, float) for number in value)
        and -85 <= value[0] <= 85
        and -180 <= value[1] <= 180
    )


def estimate(start, end, mode):
    if start == example_start and end == example_end:
        return jsonify(sample_routes[mode])
    lat1, lon1 = map(math.radians, start)
    lat2, lon2 = map(math.radians, end)
    span = math.sin((lat2 - lat1) / 2) ** 2
    span += math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    distance = 12_742_000 * math.asin(math.sqrt(min(1, span)))
    return jsonify(
        kind="estimate", distance=distance, duration=distance / (speeds[mode] / 3.6),
        points=[start, end], steps=[],
    )


@app.post("/api/route")
def get_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Choose a start point, a destination and a travel mode."), 400
    start, end, mode = data.get("start"), data.get("end"), data.get("mode")
    if not valid_point(start) or not valid_point(end) or not isinstance(mode, str) or mode not in speeds:
        return jsonify(error="Choose a start point, a destination and a travel mode."), 400
    if start == end:
        return jsonify(error="Choose two different points for your trip."), 400
    if not routing_key:
        return estimate(start, end, mode)
    upstream = Request(
        f"https://api.openrouteservice.org/v2/directions/{mode}/geojson",
        data=json.dumps({"coordinates": [start[::-1], end[::-1]]}).encode(),
        headers={"Authorization": routing_key, "Content-Type": "application/json"},
    )
    try:
        with urlopen(upstream, timeout=7) as response:
            feature = json.load(response)["features"][0]
        summary = feature["properties"]["summary"]
        return jsonify(
            kind="route", distance=summary["distance"], duration=summary["duration"],
            points=[point[:2][::-1] for point in feature["geometry"]["coordinates"]],
            steps=[step["instruction"] for segment in feature["properties"]["segments"] for step in segment["steps"]],
        )
    except (URLError, TimeoutError, ValueError, KeyError, TypeError, IndexError):
        return estimate(start, end, mode)


@app.post("/api/trips")
def start_trip():
    if not (username := session.get("username")):
        return jsonify(error="Sign in to record a trip."), 401
    with closing(connect()) as db, db:
        db.execute(
            "INSERT OR IGNORE INTO trips (username, started_at) VALUES (?, ?)", (username, int(time.time()))
        )
        trip = db.execute(
            "SELECT id, started_at FROM trips WHERE username = ? AND finished_at IS NULL", (username,)
        ).fetchone()
    return jsonify(dict(trip))


@app.post("/finish")
def finish_trip():
    if not (username := session.get("username")):
        return jsonify(error="Sign in to record a trip."), 401
    data = request.get_json(silent=True)
    trip_id = data.get("trip_id") if isinstance(data, dict) else None
    if type(trip_id) is not int or not 0 < trip_id < 2**63:
        return jsonify(error="Start a trip before finishing it."), 400
    with closing(connect()) as db, db:
        updated = db.execute(
            "UPDATE trips SET finished_at = ? WHERE id = ? AND username = ? AND finished_at IS NULL",
            (int(time.time()), trip_id, username),
        )
        if updated.rowcount:
            db.execute("UPDATE accounts SET coins = coins + 5 WHERE username = ?", (username,))
        trip = db.execute(
            "SELECT started_at, finished_at FROM trips WHERE id = ? AND username = ?", (trip_id, username)
        ).fetchone()
        coins = db.execute("SELECT coins FROM accounts WHERE username = ?", (username,)).fetchone()
    if trip is None:
        return jsonify(error="That trip could not be found."), 404
    return jsonify(coins=coins["coins"], **dict(trip))


@app.post("/upload_selfie")
def upload_selfie():
    if not (username := session.get("username")):
        return jsonify(error="Sign in to add a trip photo."), 401
    trip_id = request.form.get("trip_id", type=int)
    photo = request.files.get("selfie")
    if not trip_id or not 0 < trip_id < 2**63 or not photo:
        return jsonify(error="Choose a photo for your trip."), 400
    with closing(connect()) as db:
        trip = db.execute(
            "SELECT photo IS NOT NULL AS has_photo FROM trips WHERE id = ? AND username = ?", (trip_id, username)
        ).fetchone()
        if trip is None:
            return jsonify(error="Start a trip before adding a photo."), 404
        if trip["has_photo"]:
            return jsonify(error="This trip already has a photo."), 409
        try:
            with Image.open(photo.stream, formats=("JPEG", "PNG", "WEBP")) as image:
                if image.width * image.height > 25_000_000:
                    return jsonify(error="Choose a photo smaller than 25 megapixels."), 400
                processed = ImageOps.exif_transpose(image).convert("RGB")
                processed.thumbnail((1200, 1200))
                output = io.BytesIO()
                clean = Image.new("RGB", processed.size)
                clean.paste(processed)
                clean.save(output, format="JPEG", quality=83)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
            return jsonify(error="Choose a valid JPEG, PNG or WebP photo."), 400
        with db:
            saved = db.execute(
                "UPDATE trips SET photo = ? WHERE id = ? AND username = ? AND photo IS NULL",
                (output.getvalue(), trip_id, username),
            )
            if not saved.rowcount:
                return jsonify(error="This trip already has a photo."), 409
            coins = db.execute(
                "UPDATE accounts SET coins = coins + 5 WHERE username = ? RETURNING coins", (username,)
            ).fetchone()["coins"]
    return jsonify(coins=coins)


@app.get("/leaderboard")
def leaderboard():
    with closing(connect()) as db:
        explorers = db.execute(
            "SELECT username, coins FROM accounts WHERE coins > 0 ORDER BY coins DESC, username LIMIT 100"
        ).fetchall()
    return render_template("leaderboard.html", explorers=explorers)


@app.get("/trips/<int:trip_id>/photo")
def trip_photo(trip_id):
    username = session.get("username")
    if not username or not 0 < trip_id < 2**63:
        abort(404)
    with closing(connect()) as db:
        trip = db.execute(
            "SELECT photo FROM trips WHERE id = ? AND username = ? AND photo IS NOT NULL", (trip_id, username)
        ).fetchone()
    if trip is None:
        abort(404)
    response = send_file(io.BytesIO(trip["photo"]), mimetype="image/jpeg", download_name="trip-photo.jpg")
    response.headers["Cache-Control"] = "private, no-store"
    return response


if __name__ == "__main__":
    app.run()
