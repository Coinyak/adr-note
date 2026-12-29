use regex::Regex;
use std::sync::OnceLock;

use super::markup::{mark_line_ends, mark_table_cells, strip_markup};
use super::{collapse_whitespace, decode_html_entities};

/// 태그를 지우되 문단·표 행의 줄바꿈은 남긴 원문.
pub(in crate::lit) fn plain_lines(markup: &str) -> Option<String> {
    let text = decode_html_entities(&strip_markup(&mark_line_ends(markup)));
    let lines: Vec<String> = text.lines().map(collapse_whitespace).filter(|line| !line.is_empty()).collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// 표의 칸까지 나눈 원문. 화면 배치에도 표를 쓰는 웹페이지에는 쓰지 않는다.
pub(in crate::lit) fn plain_lines_with_cells(markup: &str) -> Option<String> {
    plain_lines(&mark_table_cells(markup))
}

/// 허가사항에서 이상반응 항목 전체를 원문 그대로 꺼낸다. 어느 문장을 보여 줄지는 화면과 복사 글에서 고른다.
/// 예전 허가사항은 항목 이름이 `부작용`이고, 일반의약품은 `…복용을 즉각 중지하고…` 항목에 이상반응을 적는다.
pub fn slice_adverse_reactions_from_doc(xml_or_html: &str) -> Option<String> {
    static ARTICLE_RE: OnceLock<Regex> = OnceLock::new();
    let articles = ARTICLE_RE.get_or_init(|| {
        Regex::new(r#"(?is)<ARTICLE[^>]*title=(?:"([^"]*)"|'([^']*)')[^>]*>(.*?)</ARTICLE>"#).unwrap()
    });
    for name in ["이상반응", "부작용", "즉각 중지"] {
        let sections: Vec<String> = articles
            .captures_iter(xml_or_html)
            .filter(|caps| caps.get(1).or(caps.get(2)).is_some_and(|title| title.as_str().contains(name)))
            .filter_map(|caps| plain_lines_with_cells(&caps[3]))
            .collect();
        if !sections.is_empty() {
            return Some(sections.join("\n"));
        }
    }
    numbered_section(&plain_lines(xml_or_html)?)
}

/// 항목 태그가 없는 웹페이지는 `4. 이상반응`부터 다음 번호인 `5.` 제목 앞까지만 읽는다. 본문의 `1.` 목록은 제목이 아니다.
/// 두 제목을 모두 찾지 못하면 메뉴나 금기 항목을 이상반응으로 인용할 수 있으므로 읽지 않는다.
fn numbered_section(text: &str) -> Option<String> {
    static HEADING_RE: OnceLock<Regex> = OnceLock::new();
    let heading = HEADING_RE.get_or_init(|| Regex::new(r"^(\d{1,2})\.\s*([가-힣].*)").unwrap());
    let parse = |line: &str| heading.captures(line).and_then(|caps| Some((caps[1].parse::<u32>().ok()?, caps[2].to_string())));
    let lines: Vec<&str> = text.lines().collect();
    let (start, number) = lines.iter().enumerate().find_map(|(index, line)| {
        let (number, title) = parse(line)?;
        let title = title.replace(' ', "");
        ["이상반응", "약물이상반응", "부작용"].iter().any(|name| title.starts_with(name)).then_some((index, number))
    })?;
    let end = lines.iter().skip(start + 1).position(|line| parse(line).is_some_and(|(next, _)| next == number + 1))?;
    Some(lines[start..=start + end].join("\n"))
}

#[cfg(test)]
mod tests {
    use super::slice_adverse_reactions_from_doc;

    #[test]
    fn returns_the_whole_adverse_reaction_section_without_cutting() {
        let filler = "<PARAGRAPH tagName=\"p\"><![CDATA[임상시험에서 이상반응은 대체로 경미하였다.]]></PARAGRAPH>".repeat(60);
        let doc = |title: &str| format!("<ARTICLE title=\"2. 신중히 투여할 것\"><PARAGRAPH><![CDATA[천식 환자]]></PARAGRAPH></ARTICLE><ARTICLE title=\"{title}\">{filler}<PARAGRAPH tagName=\"p\"><![CDATA[9) 피부 : 드물게 두드러기]]></PARAGRAPH></ARTICLE><ARTICLE title=\"5. 일반적 주의\"><PARAGRAPH><![CDATA[운전 주의]]></PARAGRAPH></ARTICLE>");
        for title in ["4. 이상반응", "3. 부작용", "4. 다음과 같을 경우 이 약의 복용을 즉각 중지하고 의사와 상의할 것"] {
            let section = slice_adverse_reactions_from_doc(&doc(title)).unwrap();
            assert_eq!(section.lines().count(), 61, "{title}");
            assert_eq!(section.lines().last(), Some("9) 피부 : 드물게 두드러기"), "{title}");
        }
    }

    #[test]
    fn untagged_page_is_read_only_between_numbered_headings() {
        let page = |heading: &str, next: &str| format!(
            "<nav>이상반응 <a class=\"module__abc\">바로가기</a></nav><div>2. 금기</div><p>이상반응으로 두드러기 병력이 있는 환자</p><h3>{heading}</h3><p>1) 피부 : 드물게 발진</p><p>2) 0.5% 두통</p><p>{next}</p><p>두드러기 주의</p>",
        );
        let section = slice_adverse_reactions_from_doc(&page("4. 이상반응", "5. 일반적 주의"));
        assert_eq!(section.as_deref(), Some("4. 이상반응\n1) 피부 : 드물게 발진\n2) 0.5% 두통"));
        assert!(slice_adverse_reactions_from_doc(&page("3. 약물이상반응", "4. 일반적 주의")).is_some_and(|text| text.starts_with("3. 약물이상반응")));
        let listed = "<h3>4. 이상반응</h3><p>1. 피부: 발진</p><p>2. 신경계: 두통</p><h3>5. 일반적 주의</h3>";
        assert_eq!(slice_adverse_reactions_from_doc(listed).as_deref(), Some("4. 이상반응\n1. 피부: 발진\n2. 신경계: 두통"));
        assert_eq!(slice_adverse_reactions_from_doc(&page("이상반응", "5. 일반적 주의")), None);
        assert_eq!(slice_adverse_reactions_from_doc(&page("4. 이상반응", "일반적 주의")), None);
    }
}
