# Usage analytics (Google Tag Manager → GA4 → BigQuery)

The site sends named events about what readers do (areas opened, firms looked at, searches,
filters, reports) to the Google Tag Manager data layer. GTM forwards them to Google Analytics 4,
and GA4's BigQuery export keeps every event with all its details, so questions like "which
firms were looked at most" can be answered with SQL. GA4's own reports work too, but they
lump rare values (most of the ~400k firm names) into an "(other)" row; BigQuery doesn't.

Code: `docs/track.js` (loaded in the `<head>` of `index.html`, `market.html`, `analysis.html`,
right after the GTM snippet) plus one-line calls in `app.js`, `builder.js`, `market-report.js`
and `analysis.js`. GTM itself is not loaded on localhost.

## What is sent

| Event | When | Details |
|---|---|---|
| `area_view` | the map moves to the nation, a state or a county | `area_level` (nation/state/county), `area_id` (US, 54, 54061), `area_name`, `ui_source` (landing, deep_link, navigate) |
| `firm_view` | a firm's details open: map dot, firm list, the list of firms at one address, or the firm table on the competitive analysis | `firm_id` (ECDS `cust_id`), `firm_name`, `firm_state`, `firm_county` (GEOID), `firm_size`, `ui_source` (map_dot, map_dot_list, firm_list, analysis_list) |
| `firm_select` | a firm is ticked for the competitive analysis ("Compare firms in: Firms") | `firm_id`, `firm_name`, `firm_county` |
| `firm_search` | the search box has been still for 1.5 s with a new term | `search_query`, `result_count` (map only), `ui_source` (map, analysis_list) |
| `filter_change` | Filters or "Compare firms in" options change | `filter_name` (filer, size, approx_locations, compare_by, compare_level, count_residents), `filter_value` |
| `report_view` | the market or competitive analysis is built | `report_type` (market, analysis), area details, `selection` (analysis: the part after `#`), `ui_source` (map, market, analysis, external, direct, in_page) |
| `print` | a report is printed | `report_type`, area |
| `subscribe_open` | "Subscribe for updates" is opened | `report_type`, area |

Every event also carries the area the reader is on (`area_level`, `area_id`, `area_name`;
on the report pages also `report_type`), so a `firm_view` says both which firm and from where.
The same firm from the same place counts once per 30 s. Parameter names avoid GA4's own
`source` and `search_term`. To send search counts without the typed text, set
`LOG_SEARCH_TERMS = false` in `track.js`.

**Check it in a browser:** on localhost (`node serve.js`), or on the live site with
`?debug_track` in the address (e.g. `https://…/index.html?debug_track#area=state:54`), every
event is printed to the browser console as `[track] {...}`.

## One-time setup

### 1. GA4 property

1. Two IDs, by design: `GTM-549WGW6Q` is the Tag Manager container (account profgarrett.com;
   the only ID in the site's HTML); `G-48SBV38T91` is the GA4
   Measurement ID, which lives *inside* the container: the constant variable
   `GA4 Measurement ID`, used by the **Google Analytics** tag (fires on *Initialization – All
   Pages*) and by `GA4 - ECDS events`. Until 2026-11-30 the site loaded `GTM-5VNP3XL3`
   instead, a Google-tag container for the same `G-48SBV38T91` that isn't in this Tag Manager
   account; it stops being used once the new HTML is live.
2. Admin → Data collection and modification → **Data streams** → web stream → Enhanced
   measurement ⚙ → Page views → Show advanced settings → **untick "Page changes based on
   browser history events"**. The map rewrites its address on every move; `area_view` already
   records those moves, so leaving this on double-counts page views.
3. Admin → Data collection and modification → **Data retention** → Event data retention:
   **14 months** (the default, 2 months, limits Explorations; BigQuery isn't affected).
4. Optional: Admin → Data streams → web stream → Configure tag settings → **Define internal
   traffic** (your office IP or WVU's range), then Admin → Data filters → set the
   "Internal Traffic" filter to *Active*, so your own testing is left out.

### 2. Google Tag Manager (tagmanager.google.com, container GTM-549WGW6Q)

Done 2026-11-30 (workspace 2, not yet published): the 15 variables, the `ECDS events` trigger
and the `GA4 - ECDS events` tag below. **Publish the container before pushing the HTML that
loads it**; an unpublished container serves nothing, so the site would send no data at all.


1. **Variables → User-Defined Variables → New**, type *Data Layer Variable*, version 2, one for
   each name below. Name each variable `DLV - <name>` and set *Data Layer Variable Name* to
   exactly `<name>`:

   `area_level`, `area_id`, `area_name`, `firm_id`, `firm_name`, `firm_state`, `firm_county`,
   `firm_size`, `ui_source`, `search_query`, `result_count`, `filter_name`, `filter_value`,
   `report_type`, `selection`

2. **Variables → Built-In Variables → Configure**: make sure *Event* (under Utilities) is ticked.
3. **Triggers → New** → *Custom Event*. Event name:
   `^(area_view|firm_view|firm_select|firm_search|filter_change|report_view|print|subscribe_open)$`,
   tick **Use regex matching**, *All Custom Events*. Name it `ECDS events`.
4. **Tags → New** → *Google Analytics: GA4 Event*.
   - Measurement ID: `{{GA4 Measurement ID}}` (constant `G-48SBV38T91`).
   - Event Name: `{{Event}}`
   - Event Parameters: 15 rows, parameter name → value, e.g. `area_level` → `{{DLV - area_level}}`,
     one per variable from step 1.
   - Triggering: `ECDS events`. Name it `GA4 - ECDS events`.
5. **Preview** (Tag Assistant): open the live site, click around, and check that
   `GA4 - ECDS events` fires with the right values. Then **Submit → Publish**.

### 3. Custom dimensions in GA4 (so the details show in GA4's reports)

Admin → Data display → **Custom definitions** → Create custom dimension, scope **Event**,
one per parameter (dimension name can be a readable label; *Event parameter* must match):

`area_level`, `area_id`, `area_name`, `firm_id`, `firm_name`, `firm_state`, `firm_county`,
`firm_size`, `ui_source`, `search_query`, `filter_name`, `filter_value`, `report_type`, `selection`

and one **custom metric** (Event scope, unit Standard): `result_count`.
(That's 14 of the 50 event-scoped dimensions a standard property allows.) Dimensions only apply
from the day they are created; BigQuery gets every parameter whether registered or not.

### 4. BigQuery export

1. In the Google Cloud console create a project (e.g. `ecds-analytics`) and enable the
   BigQuery API. Without billing it runs in the free **BigQuery sandbox**: 10 GB storage and
   1 TB of queries a month, but **tables expire after 60 days**. To keep history, add a billing
   account (at this site's traffic the cost should be pennies or nothing) and remove the default
   table expiration on the dataset, or copy the tables you need somewhere permanent.
2. GA4 Admin → Product links → **BigQuery links** → Link → choose the project, data location
   (e.g. US), tick **Daily** export (Streaming needs billing; not needed here).
3. The first table, `analytics_<property id>.events_YYYYMMDD`, appears the next day. Standard
   properties may export up to 1 million events a day.

### 5. Check

- GA4 → Reports → Realtime, or Admin → DebugView (with GTM Preview open), shows the events
  within a minute or so.
- Standard reports take 24–48 h; BigQuery tables appear daily.

## Starter queries (BigQuery)

Replace `PROJECT.analytics_PROPERTY` with your project and dataset. Paste the helper function
at the top of each query (BigQuery runs the pair as a script).

```sql
-- Helper: one event parameter as text.
CREATE TEMP FUNCTION p(params ANY TYPE, k STRING) AS ((
  SELECT COALESCE(value.string_value, CAST(value.int_value AS STRING),
                  CAST(value.double_value AS STRING), CAST(value.float_value AS STRING))
  FROM UNNEST(params) WHERE key = k));

-- 1. Counties people open (last 30 days)
SELECT p(event_params, 'area_id') AS county, ANY_VALUE(p(event_params, 'area_name')) AS name,
       COUNT(*) AS views, COUNT(DISTINCT user_pseudo_id) AS users
FROM `PROJECT.analytics_PROPERTY.events_*`
WHERE _TABLE_SUFFIX >= FORMAT_DATE('%Y%m%d', DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY))
  AND event_name = 'area_view' AND p(event_params, 'area_level') = 'county'
GROUP BY county ORDER BY users DESC LIMIT 50;
```

```sql
-- 2. Firms people look at, and how they found them
SELECT p(event_params, 'firm_id') AS firm_id, ANY_VALUE(p(event_params, 'firm_name')) AS firm,
       ANY_VALUE(p(event_params, 'firm_state')) AS state, COUNT(*) AS views,
       COUNT(DISTINCT user_pseudo_id) AS users,
       STRING_AGG(DISTINCT p(event_params, 'ui_source')) AS found_via
FROM `PROJECT.analytics_PROPERTY.events_*`
WHERE event_name IN ('firm_view', 'firm_select')
GROUP BY firm_id ORDER BY users DESC LIMIT 100;
```

```sql
-- 3. Where visitors are vs. which states they look at
SELECT geo.region AS visitor_region,
       SUBSTR(p(event_params, 'area_id'), 1, 2) AS viewed_state_fips,
       COUNT(DISTINCT user_pseudo_id) AS users
FROM `PROJECT.analytics_PROPERTY.events_*`
WHERE event_name = 'area_view' AND p(event_params, 'area_level') IN ('state', 'county')
GROUP BY 1, 2 ORDER BY users DESC;
```

```sql
-- 4. Searches, and ones that found nothing
SELECT p(event_params, 'search_query') AS term, COUNT(*) AS searches,
       COUNTIF(p(event_params, 'result_count') = '0') AS no_results
FROM `PROJECT.analytics_PROPERTY.events_*`
WHERE event_name = 'firm_search'
GROUP BY term ORDER BY searches DESC LIMIT 100;
```

```sql
-- 5. How far readers go: map → county → report
SELECT COUNT(DISTINCT user_pseudo_id) AS users,
       COUNT(DISTINCT IF(event_name = 'area_view' AND p(event_params, 'area_level') = 'county', user_pseudo_id, NULL)) AS opened_a_county,
       COUNT(DISTINCT IF(event_name = 'firm_view', user_pseudo_id, NULL)) AS opened_a_firm,
       COUNT(DISTINCT IF(event_name = 'report_view' AND p(event_params, 'report_type') = 'market', user_pseudo_id, NULL)) AS market_report,
       COUNT(DISTINCT IF(event_name = 'report_view' AND p(event_params, 'report_type') = 'analysis', user_pseudo_id, NULL)) AS competitive_analysis
FROM `PROJECT.analytics_PROPERTY.events_*`;
```

`firm_id` is the ECDS `cust_id`, so query 2 joins to `data/output/ecds_firms_<release>.csv`
(load the CSV as a BigQuery table, or save the query result and merge in pandas). Firm names
come from the map in upper case and from the competitive analysis in title case: group by
`firm_id`, not by name.

## Caveats

- Ad and tracking blockers stop GTM for part of the audience (often more among technical
  readers); treat counts as lower bounds.
- `search_query` is what readers typed. Many ECDS records are sole proprietors, so a term can
  be a person's name; the records are public, but `LOG_SEARCH_TERMS = false` turns it off.
- `user_pseudo_id` is a browser cookie, not a person: one reader on two devices counts twice.
- Check WVU's rules for analytics on university-affiliated sites, and add a short privacy note
  to the site (what is collected, that it's Google Analytics).
