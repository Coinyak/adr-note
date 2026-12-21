# 기여 방법

1인 프로젝트입니다. 외부 기여는 [Issues](https://github.com/Coinyak/adr-note/issues)로 먼저 논의해 주세요.

## 빌드 · 검증

Node.js 22와 Rust stable을 사용합니다.

```bash
npm ci
npm run verify -- frontend
npm run verify -- rust
npm run tauri dev
```

작업 전에는 [AGENTS.md](AGENTS.md)와 [개발 위키](docs/development-wiki/index.md)를 읽어 주세요. 환자 정보, EMR 원문, 실제 사례, API 키는 PR과 위키에 넣지 않습니다. 재현에는 합성 데이터만 씁니다.

## 문서 갱신 규칙

사용자에게 보이는 동작, 설치·다운로드 단계, 요구 사항, 스크린샷, 설정, 데이터 위치·형식이 바뀌면 같은 PR에 `README.md`(한국어 정본)와 `README.en.md`, `CHANGELOG.md`(Unreleased)를 함께 갱신하거나, PR 본문에 문서 변경이 필요 없는 이유를 적습니다. 문서가 갱신되거나 여전히 정확함이 확인될 때까지 PR은 완료가 아닙니다. 문서와 코드가 다르면 코드를 따릅니다.

```bash
node scripts/check-docs.mjs
```

## 릴리스 체크리스트

릴리스를 만들 때는 [릴리스 만들기](docs/development-wiki/release.md) 절차와 함께 아래를 확인합니다.

- [ ] `CHANGELOG.md`: `Unreleased`를 `## [x.y.z] - YYYY-MM-DD`로 옮겼다. 과거 항목은 고치지 않았다.
- [ ] 버전이 `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src/services/tauriBridge.ts`의 `APP_FALLBACK_VERSION`에서 일치한다 (`npm run verify -- frontend`가 검사한다).
- [ ] README의 동적 배지·Releases 링크·요구 사항이 현재 버전과 맞는다. 버전 숫자를 본문에 하드코딩하지 않았다.
- [ ] 스크린샷을 릴리스 태그에서 눈으로 다시 확인했다. 바뀐 화면은 합성 데이터로 다시 찍었고, alt 텍스트가 맞는다. 다시 찍지 않았으면 릴리스 노트에 명시하거나 낡은 이미지를 지웠다.
- [ ] 내부 링크 검사가 통과한다 (`node scripts/check-docs.mjs`, 문서 CI).
- [ ] Windows 정식 업데이트는 `personal-vX.Y.Z`와 Latest를 확인했다. 별도 인증서 서명 경로에서는 `vX.Y.Z`(annotated)를 사용했다. 릴리스 노트와 설치 파일 SHA-256을 확인했다.
- [ ] 면책·개인정보 절을 다시 읽었다. 데이터 처리가 바뀐 기능이 있으면 해당 절도 함께 고쳤다.
