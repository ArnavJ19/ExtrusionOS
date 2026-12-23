# SOP and document integration

Each document type belongs to one of the ERP's 36 SOP areas (the SOP area column of the [coverage register](REPORT_IMPLEMENTATION_COVERAGE.md)). The document page, the report page and the printed sheet name the procedures filed under that area. Only a released version, already in effect, counts. The SOP named on a document is frozen when it is submitted.

The SOP engine itself is unchanged. Tag a procedure with its area under Tasks, Procedures, Coverage and its documents show it at once.

| Stage | What it means | Opens a gate |
|---|---|---|
| Generated or issued | The sheet exists | No |
| In progress | Someone started recording | No |
| Submitted | Every required value is there | No |
| Verified | A second person checked it | Only where no approval is needed |
| Approved | A third person approved it | Yes, if no check failed and no discrepancy is open |

A gate is checked by a database trigger on the step itself, so it holds for every screen and every API. See [WORKFLOW_TRIGGER_MATRIX.md](WORKFLOW_TRIGGER_MATRIX.md). The ERP's earlier quality, commercial and safety rules still apply; a document never replaces them.

SOP compliance reports: MGT-07, XDC-16, XDC-17 and RMG-09.
