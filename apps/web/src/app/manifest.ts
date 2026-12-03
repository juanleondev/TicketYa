import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "TicketYa",
    short_name: "TicketYa",
    description: "Punto de venta y notas de venta",
    start_url: "/pos",
    display: "standalone",
    orientation: "any",
    background_color: "#ffffff",
    theme_color: "#0a0a0a",
    icons: [],
  };
}
