# Print service integration

The ERP runs on a web server and cannot see the factory's printers, so a person prints from the browser and confirms the result.

1. **Queued:** someone sends a document to a named printer.
2. **Opened:** the PDF was opened for printing. This is not proof of printing.
3. **Printed:** a person confirms the paper came out. Only then is it counted as printed.
4. **Failed:** the person says why, and it can be sent again.

A second print of the same document needs a supervisor and a reason, and is recorded as a reprint. Copies are labelled Original, Duplicate and Triplicate.

Printers are set under Documents, Configuration with a name, department, kind, paper and location. Labels are sized PDFs for a label printer's own driver.

To print without a person, a small program inside the factory network would have to collect `doc_print_jobs` and report back. That is not built. It would need its own login and must report `printed` only on the printer's own confirmation.
