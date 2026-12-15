S1 case 4, where TypeScript's refactor produced `import from "./a"` and dropped a named import. A combined `import foo, { x } from "./a"` is split correctly.
