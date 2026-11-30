# Topographic Tide & Two-Moon Orbital Simulator

An interactive 2D bird's-eye coastal street map simulator that couples **two-moon Keplerian orbital mechanics** with real global **USGS / SRTM elevation tiles** and both an equilibrium **Bathtub** flood-fill solver and a Web Worker **2D Shallow-Water Hydrodynamic** solver.

Starts zoomed into the **New York City Metro** area and lets you pan, zoom, and search any coastal city worldwide to explore how adding a second moon changes tidal amplitude, inland inundation, harbor lag, and currents across real streets.

## Features

- **Pure 2D Street Map Renderer (`Leaflet` + 2D Canvas)**: Light Streets default (with `multiply` blending so street grids and labels stay readable through flood water), plus Dark Streets and Satellite modes.
- **Global Pan, Zoom & City Search**: Dynamically loads real USGS/SRTM Terrarium elevation tiles for any viewport worldwide and searches cities via Open-Meteo Geocoding (with Nominatim fallback).
- **Two-Moon Orbital Mechanics (`src/physics/orbit.ts`, `src/physics/tides.ts`)**: Interactive controls for Second Moon mass ($M_2$), semi-major axis ($a_2$), eccentricity ($e_2$), prograde/retrograde direction, local $M_1$ baseline tide amplitude, and optional solar forcing, plus regime jump presets (Peak High, Extreme Low, Cancellation, Asymmetric/Mixed).
- **Dual Solvers (`src/sim/bathtub.ts`, `src/sim/hydrodynamic.ts`)**:
  - **Bathtub**: Connected-component BFS flood-fill (`~512×344` on desktop, `~360×240` on mobile) that respects inland barriers and highlights levee-protected basins.
  - **Hydrodynamic**: Time-stepped Arakawa-C 2D shallow-water solver (`128×128` internal in a Web Worker, upsampled onto the high-res DEM) showing estuary lag, head difference, and current velocity vectors.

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
