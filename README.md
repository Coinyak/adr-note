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
3. 표현을 다듬으려면 오른쪽 **교정 → 교정 실행**에서 필요한 제안만 적용하세요. KOPS·ISMP 금지약어 경고와 치환은 **교정** 탭에만 표시되며, 잘못 바꾼 내용은 **수정 전 복원 지점**에서 되돌릴 수 있습니다.

저장한 Ollama 모델이 의사결정 전용이라는 안내가 나오면 **모델 관리**에서 채팅을 지원하는 모델을 고른 뒤 리뷰를 다시 실행하세요.

> **환자 정보 보호** · 보고서는 로컬에 저장됩니다. 외부 AI를 쓰면 마스킹한 내용이 선택한 제공자에게 전송됩니다. 전송 대상과 남아 있는 식별정보를 확인하세요.
>
> ADR Note는 의료기기나 임상 의사결정 지원 시스템이 아닙니다. 최종 임상 판단과 KAERS 제출은 약사·의료진이 담당합니다.

## AI 리뷰 흐름

![원문이 8,000자 이하면 AI가 사실 추출과 의견 작성을 함께 처리하고, 더 길면 단계를 나눕니다. 앱이 약물과 이상반응 쌍별로 인과성을 평가하고 약사가 원문과 대조해 최종 판단합니다.](docs/guides/review-flow.svg)

리뷰 중 문헌 조회는 건너뛸 수 있습니다. 앱은 AI가 쓴 검토의견·상세내용·표의 검사값과 용량, 인용을 원문과 대조해 지우거나 숨기지 않고 확인 표시만 남깁니다. 평가자가 이미 적어 둔 값은 AI의 다른 값으로 바뀌지 않습니다. AI의 문항 점수나 표의 조치가 WHO-UMC 등급과 어긋나면 그 등급만 AI에게 한 번 더 묻고 더 높지 않은 답을 받으며, 처음 답은 쌍별 평가에 남깁니다. 긴 기록에서는 AI가 인용한 원문 단락만 보고 묻고, 검토의견에 처음 등급이 적혀 있으면 그 문장도 AI가 고칩니다. MedDRA 파일을 가져온 경우에는 앱이 이상반응을 표준 용어와 대조하고, 채팅·리뷰에서 원문·한글 LLT명 (코드)·영문 LLT명 표와 병원 입력용 복사를 제공합니다.

타임라인에서 한 줄에 시각이 여러 개면 해당 문장이나 절에서 사건과 연결되는 시각을 확인합니다. 원문 보기에서는 빈 줄 뒤 첫머리의 날짜와 간호기록의 줄머리 시각을 반영합니다.

AI가 검토의견을 보내지 않으면 기존 의견을 유지하고, 빈칸이면 그대로 두고 알립니다. AI가 약물·이상반응 쌍별 WHO-UMC 등급 없이 사례 등급만 보내면 해당 등급은 사례 요약에 표시합니다. 쌍별 평가와 다를 수 있습니다. 자동으로 만든 변동 조건은 화면의 대표 등급에 맞춰 표시합니다. 대표 등급이 Probable이면 재투여 후 재발 여부에 따른 안내를 한 줄로 보여 줍니다.

WHO-UMC 기준표는 수동 표시가 없을 때 현재 표와 일치하는 대표 약·증상 쌍의 AI 한국형 문항 근거를 보여 주며, 직접 표시하거나 고정한 항목이 있으면 우선합니다. KAERS 보고 완성도에서는 의심약의 투여 목적과 용량이 모두 입력되어 있어야 충족으로 표시합니다.

## 자주 찾는 안내

- [AI 연결과 업데이트](docs/guides/adr-note.md#setup) · [식약처 공공데이터 API 설정](docs/guides/data-go-kr-api-guide.md)
- [리뷰·교정·채팅과 MedDRA](docs/guides/adr-note.md#review) · [저장과 개인정보](docs/guides/adr-note.md#privacy)
- [변경이력](CHANGELOG.md) · [문제 신고](https://github.com/Coinyak/adr-note/issues) · [개발 위키](docs/development-wiki/index.md) · [기여 방법](CONTRIBUTING.md)

MedDRA는 정식 라이선스를 보유한 사용자가 용어 파일을 직접 가져와야 합니다. [출처와 라이선스 안내](docs/guides/adr-note.md#notices)
