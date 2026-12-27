<p align="center"><img src="public/mascot/icon.svg" width="72" alt="" /></p>
<h1 align="center">ADR Note</h1>
<p align="center">임상 약사가 약물유해반응(ADR) 보고서를 작성하고 검토하는 Windows · macOS 앱</p>
<p align="center"><a href="https://github.com/Coinyak/adr-note/releases"><strong>설치 파일 받기</strong></a> · <a href="docs/guides/adr-note.md">사용 가이드</a> · <a href="README.en.md">English</a></p>

## 설치

[Releases](https://github.com/Coinyak/adr-note/releases)에서 최신 `personal-v` 릴리스의 운영체제에 맞는 파일 하나를 받으세요. `preview-v` 시험판은 자동 업데이트에서 제외됩니다.

| 운영체제 | 설치 파일 |
| --- | --- |
| Windows 10·11 x64 | `.exe` 또는 `.msi` 중 하나. WebView2 포함 |
| macOS 13.1 이상, Apple Silicon | `.dmg`가 제공되는 릴리스에서 다운로드 |

업데이트 전에는 사용 중인 `.adr-note/` 폴더 전체를 백업하세요. 기본 위치는 `Documents/ADR_Workspace/.adr-note/`입니다.

## 첫 보고서 작성

1. **쓰기**에서 제목과 경과를 입력하세요. AI 연결 전에도 문서를 열고 편집할 수 있습니다.
2. **리뷰 →**를 눌러 의심약과 이상반응, 인과성 평가, 문헌 근거를 원문과 대조하세요.
3. 표현을 다듬으려면 오른쪽 **교정 → 교정 실행**에서 필요한 제안만 적용하세요. 잘못 바꾼 내용은 **수정 전 복원 지점**에서 되돌릴 수 있습니다.

> **환자 정보 보호** · 보고서는 로컬에 저장됩니다. 외부 AI를 쓰면 마스킹한 내용이 선택한 제공자에게 전송됩니다. 전송 대상과 남아 있는 식별정보를 확인하세요.
>
> ADR Note는 의료기기나 임상 의사결정 지원 시스템이 아닙니다. 최종 임상 판단과 KAERS 제출은 약사·의료진이 담당합니다.

## AI 리뷰 흐름

![원문이 8,000자 이하면 AI가 사실 추출과 의견 작성을 함께 처리하고, 더 길면 단계를 나눕니다. 앱이 약물과 이상반응 쌍별로 인과성을 평가하고 약사가 원문과 대조해 최종 판단합니다.](docs/guides/review-flow.svg)

리뷰 중 문헌 조회는 건너뛸 수 있습니다. 앱은 검토의견의 검사값과 용량을 원문과 대조해, 원문과 맞지 않으면 보류하고 원문에서 해당 검사 측정값을 찾지 못하면 의견은 보류 대신 확인 표시만 할 수 있습니다. 계산으로 나올 수 있는 용량이나 확실히 읽지 못한 숫자도 확인 표시만 합니다. MedDRA 파일을 가져온 경우에는 앱이 이상반응을 표준 용어와 대조하고, 채팅·리뷰에서 원문·한글 LLT명 (코드)·영문 LLT명 표와 병원 입력용 복사를 제공합니다.

## 자주 찾는 안내

- [AI 연결과 업데이트](docs/guides/adr-note.md#setup) · [식약처 공공데이터 API 설정](docs/guides/data-go-kr-api-guide.md)
- [리뷰·교정·채팅과 MedDRA](docs/guides/adr-note.md#review) · [저장과 개인정보](docs/guides/adr-note.md#privacy)
- [변경이력](CHANGELOG.md) · [문제 신고](https://github.com/Coinyak/adr-note/issues) · [개발 위키](docs/development-wiki/index.md) · [기여 방법](CONTRIBUTING.md)

MedDRA는 정식 라이선스를 보유한 사용자가 용어 파일을 직접 가져와야 합니다. [출처와 라이선스 안내](docs/guides/adr-note.md#notices)
