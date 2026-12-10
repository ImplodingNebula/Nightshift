#!/usr/bin/env bash
# Builds report/out/report.html and prints it to report/Nightshift_Report.pdf.
# Needs: the API virtualenv, playwright-cli, and a web server on the project root
# (py -3 -m http.server 8766 --bind 127.0.0.1) so the fonts and images load.
set -e
cd "$(dirname "$0")/.."
api/.venv/Scripts/python report/build.py
cd report/out
OUT="$(cd .. && (pwd -W 2>/dev/null || pwd))/Nightshift_Report.pdf"
playwright-cli goto "http://127.0.0.1:8766/report/out/report.html?t=$(date +%s)" > /dev/null
playwright-cli run-code "async page => { await page.emulateMedia({media:'print'}); await page.waitForTimeout(900); await page.pdf({path:'$OUT', format:'A4', printBackground:true, preferCSSPageSize:true, displayHeaderFooter:true, headerTemplate:'<span></span>', footerTemplate:'<div style=\"width:100%;font-size:7px;font-family:sans-serif;color:#667;padding:0 16mm;display:flex;justify-content:space-between\"><span>Nightshift - technical report</span><span><span class=\"pageNumber\"></span> / <span class=\"totalPages\"></span></span></div>'}); return 'ok' }" > /dev/null
ls -la ../Nightshift_Report.pdf
