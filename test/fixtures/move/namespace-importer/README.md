S1 case 2. An importer using `import * as A` and `A.foo()` gets a named import from the new file and `A.foo` becomes `foo`; `A` stays for the members that did not move.
