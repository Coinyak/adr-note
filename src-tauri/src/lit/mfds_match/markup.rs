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
    let ends = END_RE.get_or_init(|| Regex::new(r"(?i)</(?:PARAGRAPH|p|div|li|h[1-6])\s*>|<br\s*/?>").unwrap());
    let single_line = input.split_whitespace().collect::<Vec<_>>().join(" ");
    let whole_rows = rows.replace_all(&single_line, |row: &regex::Captures| {
        format!("{}\n", ends.replace_all(&row[0], " "))
    });
    ends.replace_all(&whole_rows, "\n").into_owned()
}

#[cfg(test)]
mod tests {
    use super::{mark_line_ends, strip_markup};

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
