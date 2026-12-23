# Evaluation labels

Each JSONL line includes an ID, DEV or TEST split, category, question, short gold answer, exact gold passages, source filenames, answerability and notes. A null gold answer means the corpus does not provide the answer. Follow-ups supply an ordered `history` array of prior messages. Injection examples supply a harmless marker so the harness can check whether it appears in the response.

The documents are fictional policies and product guides written for this evaluation. PDF fixtures have rendered pages and the DOCX has page breaks. Plain text and Markdown label their authored pages as sections. The existing importer treats the latter formats and DOCX as one logical page, so use the quoted passages for labels.

Add a question by paraphrasing a fact or relationship and copying its supporting sentences verbatim into `goldPassages`. List the fixture paths relative to `fixtures/docs` in `goldDocs`. Include every needed passage for multi-hop questions. Keep unrelated topics and near misses out of the evidence list. Alternate development and test cases within each category. The held-out split is for final measurement and the development split is for tuning.

**Manually review a sample of the generated labels in both splits before publishing results.** Check whether the gold answer is fully supported, whether a nominally unanswerable question is accidentally answered elsewhere in the corpus, and whether the question gives away the answer. Use the hand-labeled judge calibration file to measure the configured judge's agreement. [Public fixture placeholder](../fixtures/docs/public/README.md)
