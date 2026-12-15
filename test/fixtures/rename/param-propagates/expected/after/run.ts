import { MemStore, literal, OddStore } from "./src/mem";
console.log(new MemStore().get("a"), literal.get("b"), new OddStore().get("c"));
