// Vitest(Node) 전용 파일 읽기 API의 최소 타입 선언. 브라우저 번들에는 포함되지 않는다.
declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string;
}
