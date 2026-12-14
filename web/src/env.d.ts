/** App settings from app.config.json, injected by Vite at build time. */
declare const __APP__: {
  name: string;
  title: string;
  /** logo text, the part after | is coloured: "hola|vlak" */
  brand?: string;
  port: number;
  timezone: string;
  center: [number, number];
  zoom: number;
};

/** CSS imports are handled by Vite. */
declare module "*.css";

/** Vite: bundle a file as a worker and import its URL. */
declare module "*?worker&url" {
  const url: string;
  export default url;
}
