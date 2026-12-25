export interface WasmMemoryType {
    address: "i32" | "i64";
    minimum: bigint;
    maximum?: bigint;
    shared: boolean;
}
export interface WasmMemoryImport {
    module: string;
    name: string;
    type: WasmMemoryType;
}
export interface WasmMemories {
    imports: WasmMemoryImport[];
    definitions: WasmMemoryType[];
}
export declare function read_wasm_memories(module: Uint8Array): WasmMemories;
export interface WasmFunctionImport {
    module: string;
    name: string;
    /** Written as "i64,i64->i32"; null if the type is not a function type. */
    type: string | null;
}
/**
 * Reads the signature of every function import. The JavaScript API reports
 * an import's kind but not its type, and a mismatched signature would only
 * surface as a LinkError at instantiation.
 */
export declare function read_wasm_function_imports(module: Uint8Array): WasmFunctionImport[];
