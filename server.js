// Vercel entry point. Vercel looks for an Express app in server.js and serves its default export.
// The app itself is TypeScript, compiled to dist/ by the build command in vercel.json, so Vercel
// runs plain JavaScript and skips its own TypeScript step.
import "express";
export { default } from "./dist/src/main.js";
