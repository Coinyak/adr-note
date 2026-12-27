# 릴리스 만들기

릴리스는 서명·검증·게시 순서를 지킨다. Windows 설치·실행 검증을 마친 동일한 설치 파일만 초안에 올리고, 태그와 앱 버전은 같아야 한다. 설치본 검증 절차는 [설치본 검증](desktop-verification.md)을 따른다.

## Windows 업데이트 게시

[호스팅 워크플로](../../.github/workflows/ci-release.yml)를 `main`에서 수동으로 실행한다. 일반 푸시나 PR은 업데이트를 게시하지 않는다.

| 목적 | 입력 | 결과 |
| --- | --- | --- |
| 서명과 설치 검증만 | `verify_personal_release_only=true` | 게시 설정과 관계없이 릴리스와 태그를 만들지 않는다. |
| 정식 배포 | `personal_release=true`, `release_channel=stable`(기본) | `personal-vX.Y.Z`를 정식 릴리스로 게시하고 GitHub Latest로 지정한다. |
| 시험 배포 | `personal_release=true`, `release_channel=preview` | `preview-vX.Y.Z`를 시험판으로 게시한다. Latest와 앱 업데이트에 포함되지 않는다. |

수동 실행은 `main` 푸시·PR과 별도 동시 실행 그룹을 쓴다. 릴리스 중에 PR을 병합해도 실행이 취소되지는 않지만, `main`이 빌드 커밋에서 바뀌므로 게시 단계에서 중단된다. 초안을 만들기 전에 확인하지만, 파일을 올리는 사이에 병합하면 초안이 남아 같은 버전의 재실행을 막는다. 게시가 끝날 때까지 병합하지 않는다. 서명 빌드와 수동 빌드는 Rust 캐시를 쓰지 않는다.

앱은 GitHub의 시험판 표시와 관계없이 `personal-v` 태그를 찾는다. 기존 태그는 유지하고 새 시험판은 별도 접두사를 쓴다. 같은 버전의 시험판과 정식 릴리스는 각각 한 번 게시할 수 있다. 설치 검사가 없는 [자체 러너](../../.github/workflows/personal-release-selfhosted.yml)는 시험판만 게시한다.

1. 버전과 변경 기록을 확정하고 `gh workflow run ci-release.yml --ref main -f personal_release=true -f release_channel=stable`을 실행한다.
2. 같은 시도에서 필수 검사와 EXE·MSI 신규 설치 및 업그레이드가 통과했는지 확인한다. [게시 스크립트](../../.github/adr-windows-release.mjs)는 검증한 설치 파일과 서명 4개의 SHA-256을 초안과 대조하고 `main`이 그대로인지 확인한다.
3. 게시 후 [Latest](https://github.com/Coinyak/adr-note/releases/latest), 태그 커밋, EXE·MSI와 각 `.sig`를 확인한다. 이전 앱에서 업데이트를 확인해 같은 버전이 제안되는지 확인한다.
4. 동명 릴리스·초안·태그가 있으면 게시가 중단된다. 자동으로 삭제하지 않는다. 실패한 단계와 GitHub 게시 상태를 대조한 뒤 복구 방법을 결정한다.

## 별도 인증서 서명 경로 (`v*` 태그)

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
