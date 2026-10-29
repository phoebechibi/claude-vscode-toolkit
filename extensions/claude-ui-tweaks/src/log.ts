/**
 * Where every module reports: the extension's own output channel.
 *
 * Passed in rather than imported so no module owns a global and the patch
 * logic can be exercised against a plain function in a node suite.
 */
export type Log = (message: string) => void;
