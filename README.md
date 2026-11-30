# Topographic Tide & Two-Moon Orbital Simulator

An interactive 2D bird's-eye coastal street map simulator that couples **3D two-moon Keplerian orbital mechanics** with real global **USGS / SRTM elevation tiles** and a connected-component **Bathtub** flood-fill solver.

Starts zoomed into the **New York City Metro** area and lets you pan, zoom, and search any coastal city worldwide to explore how adding a second moon—including inclined and polar orbits—changes tidal amplitude, latitude regimes, and inland inundation across real streets.

## Features

- **Pure 2D Street Map Renderer (`Leaflet` + 2D Canvas)**: Light Streets default (with `multiply` blending so street grids and labels stay readable through flood water), plus Dark Streets and Satellite modes.
- **Global Pan, Zoom & City Search**: Dynamically loads real USGS/SRTM Terrarium elevation tiles for any viewport worldwide and searches cities via Open-Meteo Geocoding (with Nominatim fallback).
- **3D Two-Moon Orbital Mechanics (`src/physics/orbit.ts`, `src/physics/tides.ts`)**: Interactive controls for Second Moon mass ($M_2$), semi-major axis ($a_2$), eccentricity ($e_2$), inclination ($i_2$ from $0^\circ$ equatorial to $90^\circ$ polar), prograde/retrograde direction, equatorial $M_1$ baseline tide amplitude, and optional solar forcing, using the full 3-species Laplace equilibrium tide (semidiurnal, diurnal, and zero-mean zonal/long-period) plus regime jump presets (Peak High, Extreme Low, Cancellation, Asymmetric/Mixed).
- **Connected Flood-Fill Solver (`src/sim/bathtub.ts`)**: Fast 4-connected BFS flood-fill (`~512×344` on desktop, `~360×240` on mobile) seeded from open ocean edges that respects coastal barriers and highlights levee-protected inland basins.

## Local Development

```bash
npm install
npm run dev
```

In development, [`vite.config.ts`](vite.config.ts) proxies Esri street tiles, AWS Terrarium elevation tiles, and geocoding APIs through same-origin `/api/*` routes.

## Production Build & Deployment

```bash
npm run build
```

Outputs a self-contained static site to `dist/` with relative asset paths (`base: './'`) so it deploys cleanly anywhere without a backend server:

- **GitHub Pages**: Push to `main` and enable **Settings → Pages → Source: GitHub Actions**. The included [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds and publishes `dist/` automatically.
- **Cloudflare Pages / Netlify / Vercel**: Build command `npm run build`, output directory `dist`.
- **Embed in an existing web page**:
  ```html
  <iframe
    src="https://YOUR_DEPLOYED_URL"
    style="width: 100%; height: 820px; border: 0; border-radius: 8px;"
    loading="lazy"
    title="Topographic Tide & Two-Moon Orbital Simulator"
  ></iframe>
  ```

## Data Sources & Disclaimer

- **Street & Satellite Basemaps**: Esri ArcGIS Online (`World_Street_Map`, `World_Transportation`, `World_Dark_Gray_Base`, `World_Imagery`).
- **Elevation**: AWS Open Data Terrarium PNG tiles (Mapzen/Tilezen USGS NED & SRTM).
- **Geocoding**: Open-Meteo Geocoding API with OpenStreetMap Nominatim fallback.

> **Disclaimer**: This application is an educational and exploratory tidal/topography simulator. Public Terrarium elevation data (~10–30 m horizontal resolution) does not model seawalls, storm drains, or official hydrographic charts and should not be used for navigation or flood-safety planning.
