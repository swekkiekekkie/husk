/** The TypeScript backend (06 §3.1): TypeScript and JavaScript, which resolve symbols together. */
import type { Backend } from "../../backend-api/backend.ts";
import { syntax } from "./syntax/index.ts";

export const typescript: Backend = {
  id: "typescript",
  languages: [
    { id: "ts", displayName: "TypeScript", extensions: [".ts", ".tsx", ".mts", ".cts"], lineComment: "//" },
    { id: "js", displayName: "JavaScript", extensions: [".js", ".jsx", ".mjs", ".cjs"], lineComment: "//" },
  ],
  syntax,
};
