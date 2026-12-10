// Serves the house-bot source verbatim at /source/bots.txt (a .ts URL would be served as video), so team pages can link the full file with helpers.
import botsSrc from "../../sim/bots.ts?raw";

export const prerender = true;

export function GET() {
  return new Response(botsSrc, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
