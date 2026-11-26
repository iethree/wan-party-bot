// The page is plain HTML/CSS/JS in ui.html; wrangler bundles .html files as text.
import html from "./ui.html";

export const page = (): string => html;
