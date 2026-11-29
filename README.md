# EcoExplorer

**Take the greener way.**

EcoExplorer is a walking and cycling route planner. Pick a start and destination, compare travel modes, and earn EcoCoins when you record a trip and save a photo.

![EcoExplorer homepage with a forest cycling hero and the Manipal route planner](docs/ecoexplorer-preview.webp)

## Try it

- **Explore as a guest.** The built-in Manipal example runs from Manipal Lake to End Point Park. Choose Walk or Cycle and select **Find my route**.
- **Plan a different trip.** Select a field and click the map, enter latitude and longitude, or set your start with **Use my location**.
- **Record the trip.** Sign in to start the timer, earn 5 EcoCoins for finishing, and earn another 5 for adding a private photo. The leaderboard shows usernames and EcoCoin totals.

The Manipal sample includes saved walking and cycling routes. For other points, EcoExplorer provides a clearly labeled straight-line estimate until you configure live directions.

## Run locally

Requires Python 3.10 or later.

~~~bash
git clone https://github.com/Apoorv-Bhardwaj/ecoexplorer.git
cd ecoexplorer
python -m venv .venv
~~~

Activate the environment with `source .venv/bin/activate` on macOS or Linux, or `.\.venv\Scripts\Activate.ps1` in PowerShell. Then run the app.

~~~bash
python -m pip install -r requirements.txt
python app.py
~~~

Open [127.0.0.1:5000](http://127.0.0.1:5000/).

## Configuration

| Variable | Purpose |
| --- | --- |
| `OPENROUTESERVICE_API_KEY` | Enables live walking and cycling routes and turn-by-turn directions. Keep this server-side. |
| `ECOEXPLORER_DATA_DIR` | Directory for the SQLite database. Defaults to Flask's local `instance/` folder. |
| `ECOEXPLORER_SECRET_KEY` | Stable signing key. By default a random key is generated and stored in SQLite. |
| `ECOEXPLORER_SITE_URL` | Public HTTPS origin used in canonical URLs and social previews. |
| `ECOEXPLORER_HTTPS` | Set to `1` once the public app is served over HTTPS. |

For hosting, use a Python web service with a persistent volume for SQLite. Build with `python -m pip install -r requirements.txt` and start with `waitress-serve --listen=0.0.0.0:8080 app:app`. Set your host's port to 8080 or substitute its assigned port. Browser geolocation is available on HTTPS and localhost. Opening the map sends tile requests to OpenStreetMap. When live routing is configured, selected coordinates are sent to openrouteservice.

This version starts with a new SQLite account store. Legacy plaintext account exports should stay private and out of the published app. If you configured an earlier release with the exposed routing credential, revoke and replace it before enabling live directions.

## Credits

Built with Flask, SQLite, and [Leaflet](https://leafletjs.com/). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The Manipal sample routes were calculated with [FOSSGIS's OSRM service](https://routing.openstreetmap.de/about.html). Live directions are provided by [openrouteservice](https://openrouteservice.org/) when configured. The Western Ghats-inspired imagery was generated for this project.
