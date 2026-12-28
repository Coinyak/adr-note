use regex::Regex;
use std::sync::OnceLock;

/// 식약처 허가사항 XML·HTML에서 태그만 지우고 본문 글자는 남긴다.
/// 본문을 감싼 `<![CDATA[...]]>`는 껍데기만 벗긴다. 본문이 중간에서 잘려 한쪽 표식만 남아도 같다.
/// `<0.1%`·`ANC < 500`·`ALT <ULN` 같은 부등호는 태그 문법이 아니므로 지우지 않는다.
pub(super) fn strip_markup(input: &str) -> String {
    static MARKUP_RE: OnceLock<Regex> = OnceLock::new();
    let markup = MARKUP_RE.get_or_init(|| {
        Regex::new(concat!(
            r"(?s)<!--.*?-->|<\?.*?\?>|<![A-Za-z][^>]*>",
            r"|</?[A-Za-z][A-Za-z0-9:_-]*",
            r#"(?:\s+(?:[A-Za-z_:][A-Za-z0-9_:.-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+)|[a-z][a-z-]*))*"#,
            r"\s*/?>",
        ))
        .unwrap()
    });
    let unwrapped = input.replace("<![CDATA[", " ").replace("]]>", " ");
    markup.replace_all(&unwrapped, " ").into_owned()
}

/// 원문의 문단과 표의 행을 한 줄씩 나눈다. 문장을 그대로 인용하려면 이 경계가 필요하다.
/// 표 칸 안의 문단은 나누지 않는다. 나누면 빈도와 이상반응이 떨어진다.
pub(super) fn mark_line_ends(input: &str) -> String {
    static ROW_RE: OnceLock<Regex> = OnceLock::new();
    static END_RE: OnceLock<Regex> = OnceLock::new();
    let rows = ROW_RE.get_or_init(|| Regex::new(r"(?i)<tr\b.*?</tr\s*>").unwrap());
    let ends = END_RE.get_or_init(|| Regex::new(r"(?i)</(?:PARAGRAPH|p|div|li|item|title|caption|h[1-6])\s*>|<br\s*/?>").unwrap());
    let single_line = input.split_whitespace().collect::<Vec<_>>().join(" ");
    let whole_rows = rows.replace_all(&single_line, |row: &regex::Captures| {
        format!("{}\n", ends.replace_all(&row[0], " "))
    });
    ends.replace_all(&whole_rows, "\n").into_owned()
}

/// 표의 칸을 `| 흔하게 | 두통 |`처럼 나눈다. 칸이 붙으면 어느 빈도의 이상반응인지 알 수 없다.
/// 세로로 병합한 칸은 아래 행에도 적고, 가로로 병합한 칸은 나머지를 빈칸으로 두어 머리글과 자리를 맞춘다.
pub(super) fn mark_table_cells(input: &str) -> String {
    static PIECE_RE: OnceLock<Regex> = OnceLock::new();
    static CELL_RE: OnceLock<Regex> = OnceLock::new();
    let pieces = PIECE_RE.get_or_init(|| {
        Regex::new(r"(?is)<(?:table|tbody)\b[^>]*>|<caption\b[^>]*>(.*?)</caption\s*>|<tr\b[^>]*>(.*?)</tr\s*>").unwrap()
    });
    let cells = CELL_RE.get_or_init(|| Regex::new(r"(?is)<t[dh]\b([^>]*)/>|<t[dh]\b([^>]*)>(.*?)</t[dh]\s*>").unwrap());
    // 위 행에서 내려온 칸: (남은 행 수, 글)
    let mut merged: Vec<(usize, String)> = Vec::new();
    pieces
        .replace_all(input, |piece: &regex::Captures| {
            if let Some(caption) = piece.get(1) {
                return format!("<caption>| {} |</caption>", caption.as_str());
            }
            let Some(row) = piece.get(2) else {
                merged.clear();
                return piece[0].to_string();
            };
            let mut texts: Vec<String> = Vec::new();
            for cell in cells.captures_iter(row.as_str()) {
                take_merged(&mut texts, &mut merged);
                let attributes = cell.get(1).or(cell.get(2)).map_or("", |found| found.as_str());
                let text = cell.get(3).map_or("", |found| found.as_str());
                for offset in 0..merged_count(attributes, "colspan") {
                    let text = if offset == 0 { text } else { "" };
                    if merged.len() <= texts.len() {
                        merged.resize(texts.len() + 1, (0, String::new()));
                    }
                    merged[texts.len()] = (merged_count(attributes, "rowspan") - 1, text.to_string());
                    texts.push(text.to_string());
                }
            }
            take_merged(&mut texts, &mut merged);
            format!("<tr>| {} |</tr>", texts.join(" | "))
        })
        .into_owned()
}

/// 다음 자리가 위 행에서 내려온 칸이면 그 글로 채운다.
fn take_merged(texts: &mut Vec<String>, merged: &mut [(usize, String)]) {
    while let Some((rows, text)) = merged.get_mut(texts.len()).filter(|(rows, _)| *rows > 0) {
        *rows -= 1;
        texts.push(text.clone());
    }
}

/// `rowspan`·`colspan`에 적힌 병합 칸 수. 적혀 있지 않으면 한 칸이다.
fn merged_count(attributes: &str, name: &str) -> usize {
    static SPAN_RE: OnceLock<Regex> = OnceLock::new();
    let spans = SPAN_RE.get_or_init(|| Regex::new(r#"(?i)\b(rowspan|colspan)\s*=\s*["']?(\d{1,2})"#).unwrap());
    spans
        .captures_iter(attributes)
        .find(|span| span[1].eq_ignore_ascii_case(name))
        .and_then(|span| span[2].parse().ok())
        .map_or(1, |count: usize| count.max(1))
}

#[cfg(test)]
mod tests {
    use super::{mark_line_ends, mark_table_cells, strip_markup};

    fn plain(input: &str) -> String {
        strip_markup(input).split_whitespace().collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn unwraps_complete_and_truncated_cdata() {
        assert_eq!(plain("<P><![CDATA[발진]]></P><P><![CDATA[두통]]></P>"), "발진 두통");
        assert_eq!(plain("발진]]></P><P><![CDATA[두통"), "발진 두통");
        assert_eq!(plain("<P><![CDATA[]]></P>"), "");
    }

    #[test]
    fn keeps_table_cells_apart_and_in_their_columns() {
        let rows = |input: &str| {
            strip_markup(&mark_line_ends(&mark_table_cells(input))).lines().map(plain).filter(|line| !line.is_empty()).collect::<Vec<_>>()
        };
        let table = r#"<table><caption>표 1. 빈도</caption><tr><td rowspan="2"><p>부위</p></td><td colspan='2'>빈도</td></tr><tr><td>흔하게</td><td>드물게</td></tr>
            <tr><td>피부</td><td>발진<br/>두드러기</td><td/></tr></table><p>끝</p>"#;
        assert_eq!(rows(table), ["| 표 1. 빈도 |", "| 부위 | 빈도 | |", "| 부위 | 흔하게 | 드물게 |", "| 피부 | 발진 두드러기 | |", "끝"]);
        let merged = "<tbody><tr><td rowspan=2>소화기</td><td>흔하게</td><td rowspan=2>주1</td></tr><tr><td>드물게</td></tr><tr><td>전신</td><td>발열</td></tr></tbody>";
        assert_eq!(rows(merged), ["| 소화기 | 흔하게 | 주1 |", "| 소화기 | 드물게 | 주1 |", "| 전신 | 발열 |"]);
        // 앞 표에서 덜 채운 병합 칸은 다음 표로 넘어가지 않는다.
        assert_eq!(rows("<table><tr><td rowspan=3>가</td></tr></table><table><tr><td>나</td></tr></table>"), ["| 가 |", "| 나 |"]);
    }

    #[test]
    fn keeps_paragraphs_and_table_rows_on_their_own_lines() {
        let rows = |input: &str| {
            strip_markup(&mark_line_ends(input)).lines().map(plain).filter(|line| !line.is_empty()).collect::<Vec<_>>()
        };
        let xml = "<PARAGRAPH tagName=\"p\"><![CDATA[1) 피부:\n발진]]></PARAGRAPH>\n<PARAGRAPH tagName=\"table\"><![CDATA[<tr><td><p>흔하게</p></td><td><p>두통</p></td></tr><tr><td>드물게</td><td>실신</td></tr>]]></PARAGRAPH>";
        assert_eq!(rows(xml), ["1) 피부: 발진", "흔하게 두통", "드물게 실신"]);
        assert_eq!(rows("<p>발진</p><p>두통<br/>구토</p>"), ["발진", "두통", "구토"]);
        assert_eq!(rows("<table><tr><td><p>흔하게</p></td><td><p>두통<br>구토</p></td></tr></table><p>끝</p>"), ["흔하게 두통 구토", "끝"]);
    }

    #[test]
    fn keeps_inequality_signs_that_are_not_tags() {
        for text in ["드물게(<0.1%) 과민반응", "ANC < 500, 혈소판 > 10만", "ALT <ULN 이고 AST >ULN", "1% <발현율< 10%"] {
            assert_eq!(plain(&format!("<p>{text}</p>")), text);
        }
    }

    #[test]
    fn removes_tags_attributes_comments_and_declarations() {
        assert_eq!(
            plain("<?xml version=\"1.0\"?><!DOCTYPE html><!-- 메모 --><td nowrap width=10 title=\"a > b\">발진<br/><B>두통</B></td>"),
            "발진 두통",
        );
    }
}
