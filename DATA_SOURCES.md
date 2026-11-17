# Data sources

All data is read at call time from city open data portals. No key is needed.

| City | URL | Rows | Used for |
| --- | --- | --- | --- |
| New York City | `https://data.cityofnewyork.us/resource/43nn-pn8j.json` | one per violation | DOHMH inspections: score (points), letter grade A/B/C/Z/P/N, action (including closures), violation code and description, critical flag |
| Chicago | `https://data.cityofchicago.org/resource/4ijn-s7e5.json` | one per inspection | CDPH food inspections: result (Pass, Pass w/ Conditions, Fail, ...), inspection type, risk level, violations with inspector comments |
| Austin | `https://data.austintexas.gov/resource/ecmv-9xxi.json` | one per inspection | Austin Public Health inspection scores (out of 100) for the last 3 years |
| Boston | `https://data.boston.gov/api/3/action/datastore_search_sql` (resource `4582bec6-2b4f-4f9e-bc55-cbaa73117f4c`) | one per violation | Inspectional Services results (HE_Pass, HE_Fail, ...), violation level and status, inspector comments |

Queries use SoQL (`$where`, `$group`) on the Socrata portals and SQL on Boston's CKAN datastore. Names are matched with case-insensitive LIKE on alphanumeric words only, so user text never reaches a query as raw SQL.

Newest published inspection on 2026-11-17: New York City 2026-11-14, Chicago 2026-11-13, Austin 2026-10-23, Boston 2026-11-13.

Checked and not used: Montgomery County MD (`data.montgomerycountymd.gov/resource/5pue-gfbe`, newest 2024-10-03), Dallas (`www.dallasopendata.com/resource/dri5-wcct`, newest 2024-02-29), San Francisco (`data.sf.gov/resource/pyih-qa8i`, newest 2019-11-28), King County WA (`data.kingcounty.gov/resource/f29f-zza5`, HTTP 403 login required).

NYC Open Data, the Chicago Data Portal and City of Austin Open Data publish these datasets for public use; Analyze Boston publishes this one under the Open Data Commons Public Domain Dedication and License (PDDL).
