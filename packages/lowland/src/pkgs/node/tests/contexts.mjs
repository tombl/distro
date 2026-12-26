// SPDX-License-Identifier: MIT
// Prints how many of 100 contexts that nothing refers to are freed. V8 can't
// scan the stack here, so only a collection that starts from the event loop,
// where the stack holds nothing, can free what C++ objects refer to.
import vm from "node:vm";

let freed = 0;
const registry = new FinalizationRegistry(() => freed++);
for (let i = 0; i < 100; i++) registry.register(vm.createContext({}), undefined);
await gc({ type: "major", execution: "async" });
setTimeout(() => console.log(freed), 0);
