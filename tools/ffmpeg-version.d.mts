/** A test known to fail on an FFmpeg older than the one the engine is tested with: where it does, its failure says which it needs. */
export declare function onTestedFfmpeg<Given extends unknown[], T>(test: (...given: Given) => T | Promise<T>): (...given: Given) => Promise<T>;
