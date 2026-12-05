# 릴리스 만들기

릴리스는 서명·검증·게시 순서를 지킨다. Windows 설치·실행 검증을 마친 동일한 설치 파일만 초안에 올리고, 태그와 앱 버전은 같아야 한다. 설치본 검증 절차는 [설치본 검증](desktop-verification.md)을 따른다.

## 태그 릴리스

- 태그 릴리스는 서명 및 공증에 필요한 GitHub Actions 비밀값이 없으면 실패한다.
- Windows 설치 시험은 최초 설치와 0.1.0에서의 업그레이드를 각각 확인한다. 업그레이드 시험은 기존 초안의 체크섬 고정 설치 파일을 사용하므로 해당 기준 파일을 보존해야 한다.
- 빌드가 끝나면 설치·실행 검증을 통과한 설치 파일만 릴리스 초안에 올린다.

## 서명 인증서

- macOS 서명에는 `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`가 필요하다.
- Windows 서명에는 Base64 PFX의 `WINDOWS_CERTIFICATE`와 `WINDOWS_CERTIFICATE_PASSWORD`가 필요하다.
- 인증서와 비밀번호를 소스 코드에 넣지 않는다.

## 개인용 Windows 업데이트 서명

- 개인용 Windows 업데이트 릴리스에는 Actions secret `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`와 Actions variable `ADR_UPDATER_PUBLIC_KEY`가 필요하다.
- 공개키가 앱 빌드에 포함되므로 키를 바꾸면 기존 설치본은 새 릴리스를 검증할 수 없다.
- 업데이트 서명 키는 Windows 게시자 인증서와 별개다.

## MCP 등록 메모

- MCP 등록은 설정을 저장하는 기능이며 실제 클라이언트 연결 성공을 보장하지 않는다.
- 앱을 이동하거나 작업 폴더를 바꾸면 클라이언트 설정을 다시 등록하고 확인한다.
- macOS에서 임시 격리 경로로 실행 중이면 앱을 응용 프로그램 폴더로 옮긴 후 등록해야 한다.
