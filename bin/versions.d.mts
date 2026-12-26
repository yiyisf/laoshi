export declare function newer(a: string, b: string): boolean;
export declare function satisfies(version: string, range: string): boolean;
export declare function rootOfProgram(kitRoot: string): string | null;
export declare function programHome(kitRoot: string): string | null;
export declare function versionDirOf(kitRoot: string): string | null;
export declare function currentInstall(home: string): { root: string; version: string } | null;
export declare function markInUse(kitRoot: string): void;
export declare function usersOf(versionDir: string): number[];
