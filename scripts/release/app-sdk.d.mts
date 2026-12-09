export const appSdkSource: string;
export const appSdkRoot: string;
export function appSdkFiles(version: string): Promise<Record<string, Buffer>>;
