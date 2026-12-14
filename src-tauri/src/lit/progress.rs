/// Reports the first PubMed hits and tells the caller whether a search can continue.
pub(crate) fn report_pubmed_found<F: Fn(String)>(report: &F, pmids: &[String]) -> bool {
    if pmids.is_empty() {
        return false;
    }
    for pmid in pmids.iter().take(3) {
        report(format!(
            "PubMed 문헌 발견 · PMID {pmid} · https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
        ));
    }
    true
}
