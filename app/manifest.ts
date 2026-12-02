import type { MetadataRoute } from "next";

// FS-34: ExtrusionOS installs as an app (home-screen icon, full screen, opens on the shop-floor stations).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ExtrusionOS — Omalco",
    short_name: "ExtrusionOS",
    description: "Omalco Extrusion shop floor: press, saw, ageing, QC, packing, gate, furnace and safety.",
    start_url: "/floor",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    lang: "en-IN",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ],
    shortcuts: [
      { name: "Call for help", url: "/floor/help", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Report incident", url: "/safety/new", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] }
    ]
  };
}
