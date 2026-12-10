export interface Disposable {dispose(): void}
export interface WorkerHost {
 host: {call(method: string, params?: unknown): Promise<any>; has(method: string): boolean};
 panels: {handle(name: string, handler: (input: any, context: {signal: AbortSignal}) => unknown): Disposable; post(event: string, payload?: unknown): void};
 storage: {get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>};
 settings: {get(key?: string): Promise<unknown>; onDidChange(handler: () => void): Disposable};
 secrets: {get(key: string): Promise<string|null>; set(key: string,value: string): Promise<void>; delete(key: string): Promise<void>};
}
