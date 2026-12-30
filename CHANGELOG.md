# Changelog

## [0.10.13] - 2026-12-30

`get_attachments` 의 `mode: "extract"` 가 PDF 첨부를 하나도 읽지 못하던 것을 고친다(#48, @jeongshlaw).

| PDF 첨부 받기 | 0.10.12 | 0.10.13 |
| --- | --- | --- |
| 본문이 나온 공시(사업보고서, 주요사항, 일괄신고서, 지분, 감사, 합병) | 8건 중 0건 | 8건 중 8건 |

### Fixed

- `get_attachments`: 첨부 파일을 받을 때 내려받기 화면 주소를 `Referer` 로 보낸다. 이 헤더가 없으면 DART 가 HTTP 200 에 0바이트를 보내 `EMPTY_INPUT` 으로 끝났다(#48)

## [0.10.12] - 2026-12-28

@renovys 님의 PR 4건(#44~#47)을 넣었다. `disclosure_anomaly` 를 연도 지정 없이 쓰거나 `buffett_quality_snapshot` 으로 자본잠식 회사를 본다면 올리는 것이 좋다.

상장사 150곳의 실제 응답으로 비교했다.

| 항목 | 0.10.11 | 0.10.12 |
| --- | --- | --- |
| `disclosure_anomaly` 기본 조회가 찾은 감사인 교체 | 38건 | 60건 |
| 같은 조회에서 감사정보를 다 확인하지 못한 회사 | 149곳 | 58곳 |
| 몰린 분기가 없는데 `strong_*_cluster` 로 나온 회사 | 7곳 | 0곳 |
| 2년 연속 완전자본잠식인 회사의 평균 ROE(예) | 189.54% | -35.14% |
| 삼성전자 최근 3년 공시 가운데 읽은 것 | 2,000건 | 4,027건 |

종료일을 2024년 말로 지정한 `disclosure_anomaly` 는 150곳 모두 결과가 같다.

### Changed

- `disclosure_anomaly`: `audit_years` 를 지정하지 않으면 사업보고서가 나온 최근 3년을 비교한다. 제출 기한이 지났는데 자료가 없는 해는 전처럼 `감사정보 없음` 으로 알린다. 감사정보 요청이 한두 번 늘어난다(#44)
- `buffett_quality_snapshot`: 첫 해와 마지막 해가 연결과 별도로 다르면 매출·순이익 CAGR 을 `null` 로 둔다. 연결 우선으로 조회했으면 `prefer_consolidated: false` 로 다시 볼 수 있다고 알린다(#45)
- `insider_signal`: 기준 인원이 한 분기에 모인 적이 있어야 `strong_buy_cluster`·`strong_sell_cluster` 를 낸다(#46)

### Added

- `buffett_quality_snapshot`: 해마다 `fs_div`(연결 CFS, 별도 OFS), 자본잠식과 기준 전환을 알리는 `warnings`(#45)
- `disclosure_anomaly`: `stats.disclosures_truncated`(#47)

### Fixed

- `buffett_quality_snapshot`: 자본총계가 0 이하인 해의 순손실이 플러스 ROE 로, 부채비율이 마이너스로 나오던 것(#45)
- `disclosure_anomaly`: 공시가 2,000건을 넘으면 앞 기간을 표시 없이 빼던 것. 10,000건까지 읽는다(#47)

## [0.10.11] - 2026-12-28

원문이나 XBRL 을 내려받지 못했을 때 이유를 바로 알 수 있게 한다. @renovys 님의 PR(#43)에 실제 응답 꼴인 XML 을 더했다.

| 호출 | 0.10.10 | 0.10.11 |
| --- | --- | --- |
| 없는 접수번호로 `download_document` | `비-ZIP 응답 (147B): <?xml version="1.0" …` | `[013] 접수번호 오류 : 20240101000001` |
| XBRL 이 없는 보고서로 `get_xbrl` | `비-ZIP 응답 (147B): <?xml version="1.0" …` | `[014] 파일이 존재하지 않습니다.` |

정상으로 내려받은 공시 원문과 XBRL 은 0.10.10 과 같다.

### Fixed

- `download_document`·`get_xbrl`·`dart_raw`·기업코드 내려받기: ZIP 대신 온 XML 오류의 상태 코드와 메시지를 알린다
- 같은 자리에 512바이트가 넘거나 BOM 으로 시작하는 JSON 오류가 와도 상태 코드와 메시지를 알린다(#43)
- 앞 두 글자만 `PK` 인 응답을 ZIP 으로 받아들이지 않는다(#43)

## [0.10.10] - 2026-12-27

@renovys 님의 PR 5건(#38~#42)을 넣었다. 옛 공시 원문을 읽거나 `disclosure_anomaly` 에 지난 종료일을 지정한다면 올리는 것이 좋다.

| 호출 | 0.10.9 | 0.10.10 |
| --- | --- | --- |
| 사용자 정의 문자가 한 글자라도 든 CP949 공시 원문의 `download_document` | 본문 전체가 변환 실패 | 본문을 읽고 그 글자를 알림 |
| `disclosure_anomaly` 에 `end` 만 지정(예: 2020-02-29) | 시작일이 오늘의 3년 전이라 기간이 거꾸로 됨 | 종료일의 3년 전부터 조회 |
| 따옴표가 섞인 속성이 16,000번 반복되는 원문의 정리 시간 | 4.4초 | 0.01초 미만 |

상장사 240곳의 실제 응답(846번 호출)과 1999~2025년 공시 원문 102건은 0.10.9 와 결과가 모두 같다.

### Fixed

- `download_document`: 옛 공시에 Windows-949 사용자 정의 문자가 있으면 문서 전체를 읽지 못하던 것. 그 글자는 유니코드 전용 영역에 두고 `warning` 으로 알린다. CP949 로 선언한 원문도 같다(#42)
- `download_document`: 작은따옴표나 등호 뒤 공백이 있는 속성값에 `>` 가 들면 값의 일부가 본문과 표에 나오던 것. 라벨 안에 적힌 `COLSPAN` 은 병합으로 읽지 않는다(#41)
- `disclosure_anomaly`: 시작일을 생략하면 종료일의 3년 전으로 계산한다. 기본 종료일은 한국 시간의 오늘이다(#38)
- `insider_signal`: 접수번호와 모든 칸이 같은 행이 반복되면 한 번만 집계한다(#40)
- `buffett_quality_snapshot`: 매출원가나 비지배지분 순이익을 매출과 순이익으로 고르지 않는다. 총액이 없으면 비워 둔다(#39)

### Changed

- `search_disclosures`: `corp` 를 빈 문자열로 보내면 오류로 알린다. 회사 조건이 빠진 채 전체 공시가 조회됐다. 생략하면 전처럼 전체를 조회한다(#38)
- `disclosure_anomaly`: 달력에 없는 날짜와 거꾸로 된 기간을 요청 전에 거부한다(#38)
- `disclosure_anomaly`·`get_major_holdings`·`get_corporate_event`·`get_securities_filing`: 기간을 "2024. 1. 5.", "2024-1-5", "2024년 1월 5일" 로 적어도 된다

## [0.10.9] - 2026-12-27

@renovys 님의 PR 5건(#33~#37)을 넣고, 실제 OpenDART 자료로 0.10.8 과 비교하며 찾은 문제를 함께 고쳤다. `get_corporate_event` 를 기간 없이 부르거나 "삼성물산", "SK" 처럼 옛 법인과 이름이 같은 회사를 조회한다면 올리는 것이 좋다.

| 호출 | 0.10.8 | 0.10.9 |
| --- | --- | --- |
| `get_corporate_event` 에서 `start` 나 `end` 를 생략 | 늘 0건 | 2015년부터 오늘까지 조회 |
| "삼성물산", "SK", "국민은행", "하나은행" 조회 | 합병 전의 옛 법인 | 두 법인의 종목코드와 변경일을 알리고 고르게 함 |
| 이름이 같은 비상장 법인이 있는 상장사 515곳 | 상장사로 조회 | 상장사로 조회 |

상장사 122곳의 주요사항보고서·증권신고서·재무지표 8,128행은 0.10.8 과 모두 같다.

### Fixed

- `get_corporate_event`: `start` 와 `end` 는 생략할 수 있다고 안내하면서, 하나라도 빠지면 DART 가 오류(100)로 답해 "0건"으로 나오던 것. 시작일은 2015-01-01, 종료일은 오늘로 채운다
- 회사 이름 조회: 상장사끼리 이름이 같은 30쌍은 종목코드가 낮은 쪽을 골랐다. 지금 상장된 법인이 있는 26쌍 가운데 17쌍이 상장이 끝난 쪽이었다. 이제 추측하지 않고 후보를 알린다(#35)
- 회사 이름 조회: 이름이 정확히 같은 비상장 법인이 있으면 이름 일부만 같은 상장사보다 먼저 고른다. "포스코"가 포스코엠텍으로, "롯데"가 롯데푸드로 조회됐다. 이름이 같은 비상장 법인이 여럿이면 후보를 알린다(#35)
- 회사 이름 검색: `%` 와 `_` 를 검색 기호가 아니라 글자로 찾는다(#35)
- `get_corporate_event`: 결정일과 대신 쓴 접수일을 `date_source` 로 구분한다. 조회에 실패한 유형은 `failed_types`, 확인이 덜 된 유형은 `unverified_types` 에 적는다(#37)
- `get_securities_filing`: 다른 법인의 행을 제외하고, 그룹과 목록에 같은 상세가 함께 오면 한 번만 집계한다. 응답이 온전하지 않으면 `partial` 과 `warning` 으로 알린다(#37)
- `get_financial_indicators`: 한 회사의 지표값이 비어 오면 재무제표 기준이 다르다고 경고하던 것(#36)

### Changed

- `dart_raw` 의 `list`: 회사·기간·유형 조건을 빈 문자열로 보내면 오류로 알린다. 조건이 빠진 채 더 넓은 범위가 조회됐다(#34)
- `get_securities_filing`: 달력에 없는 날짜와 거꾸로 된 기간을 요청 전에 거부한다. DART 조회에 실패하면 상태 코드를 담은 결과 대신 오류로 답한다(#37)

## [0.10.8] - 2026-12-27

0.10.7 의 `disclosure_anomaly` 가 감사인과 의견을 확인하고도 "미확인"으로 답하는 회사가 많던 것을 고쳤다. 0.10.7 은 대기업 6곳으로만 비교해 놓쳤고, 이번에는 상장사 표본으로 다시 비교했다.

| 상장사 311곳의 2022·2024 사업보고서(응답 461건) | 0.10.6 | 0.10.7 | 0.10.8 |
| --- | --- | --- | --- |
| 감사인과 의견을 모두 읽은 응답 | 450 | 363 | 440 |

0.10.8 이 읽지 않은 21건은 응답이 비어 있거나(9건), 의견 칸이 비었거나 의견이 아닌 글이 있거나(8건), 같은 기수가 당기와 전기에 모두 나와 어느 회사의 표인지 알 수 없는 것(4건)이다. 다른 도구는 상장사 244곳에서 재무정보·주주·임원보수·배당·직원·공시 검색의 행이 0.10.6 과 모두 같다.

### Fixed

- `disclosure_anomaly`: 연결재무제표가 없는 회사는 빈 행이 하나 더 오는데, 이것을 의견이 빠진 것으로 보던 것
- `disclosure_anomaly`: "2024년(제21기)", "제07기 (당기)", "FY2024 (당기)", "제7(당)기"처럼 적은 기수와 "적정(공정)", "별도 : 적정 연결 : 적정"처럼 적은 의견을 읽지 못하던 것. 뜻을 알 수 없는 의견은 원문을 `message` 에 함께 적는다
- `disclosure_anomaly`: 전기까지 "당기"로 적은 응답은 가장 큰 기수를 당기로 읽는다. 다음 해 보고서와 대조한 9건이 모두 맞았다
- `disclosure_anomaly`: 가운데 해의 감사인을 모르면 앞뒤 해의 감사인이 달라도 교체를 0회로 집계하던 것
- `disclosure_anomaly`: "특이사항 없음", "해당없음"을 강조사항으로 싣던 것
- `get_financial_indicators`: 활동성지표처럼 한 분류의 값이 모두 비어 오면 `incomplete` 로 표시하던 것

## [0.10.7] - 2026-12-27

@renovys 님의 PR 10건(#23~#32)을 넣고, 실제 OpenDART 응답으로 0.10.6 과 비교하며 찾은 문제를 함께 고쳤다.

| 호출 | 0.10.6 | 0.10.7 |
| --- | --- | --- |
| `get_xbrl` 5개 회사의 2025년 1분기·반기·3분기 보고서 15건 | 모두 빈 표 | 모두 재무상태표·손익계산서·현금흐름표가 나옴 |
| `get_xbrl` 카카오·에코프로 2024 사업보고서의 합계 불일치 | 4건, 6건 | 1건, 3건 |
| `download_document` 삼성전자 2024 사업보고서, markdown | 1,131,570자(안쪽 표가 두 번 나옴) | 1,092,179자 |

분기·반기 표의 금액은 DART 재무제표 API 에 같은 계정이 있으면 당기와 전기 모두 일치했다. 재무정보·주주·임원보수·정기보고서·지분공시·공시 검색·이상 징후 조회 175건의 결과는 0.10.6 과 같다.

### Changed

- `get_periodic_report`: 자료가 없으면(013) 오류 대신 `count: 0` 과 `status: "013"` 을 돌려준다 (#30)
- `search_disclosures`: 한 쪽만 조회할 때 전체 건수를 확인할 수 없으면 `total_count` 와 `total_pages` 가 `null` 이다. 달력에 없는 날짜는 조회하기 전에 거절하고, 기본 날짜는 한국 시간으로 정한다 (#24)
- `get_attachments`: 이름이 같고 링크가 다른 첨부는 `index` 도 지정해야 한다 (#26)
- `get_xbrl`: 원화가 아닌 단위는 숫자 옆에 적는다. 기간이 있는 표의 머리말에는 시작일과 종료일을 함께 적는다 (#27)
- 서버가 보낸 오류 문구를 그대로 싣지 않는다. 상태 코드의 뜻, 시간 초과, HTTP 상태로 원인을 알린다 (#24, #29~#32)

### Fixed

- `get_xbrl`: 1분기·반기·3분기 보고서의 표가 경고 없이 늘 비던 것. 사업보고서의 기간 표기만 읽고 있었다. 손익은 누적 기간을 전년 같은 기간과, 재무상태표는 전기말과 비교한다 (#27)
- `get_xbrl`: 시점 금액과 기간 금액, 단위가 다른 금액을 섞어 더해 합계가 맞지 않는다고 알리던 것. 큰 금액은 `exact_values` 에 원문 그대로 담고, 검증하지 못한 합계는 사유별로 `validation_skipped` 에 집계한다 (#27)
- `download_document`: 표 안에 든 표가 바깥 표에도 한 번 더 나오던 것. 여러 파일 가운데 길이 제한으로 빠진 본문을 `file_coverage` 에 표시하고, UTF-8 로 잘못 적힌 CP949 공시를 읽는다 (#25)
- `get_attachments`: 한 화면에 여러 공시가 있을 때 다른 공시의 첨부를 열거나, ZIP 안의 번호가 목록과 어긋나던 것 (#26)
- `get_financials`: 요청하지 않은 회사나 연도의 행이 섞이면 손익이 빠지던 것. 같은 계정의 값이 서로 다르면 `warnings` 로 알린다 (#23)
- `get_financial_indicators`: 같은 지표에 다른 값이 오면 마지막 값을 쓰고 두 건으로 집계하던 것. 회사마다 결산일이 다르면 따로 표시하고, 한 분류가 실패해도 나머지를 돌려준다 (#31)
- `disclosure_anomaly`: 전기 감사의견이 먼저 오면 당기 의견으로 읽던 것. 확인하지 못한 해가 있으면 `audit_incomplete` 로 알리고 "이상 없음"이라고 하지 않는다 (#32)
- `get_shareholders`·`get_executive_compensation`·`get_periodic_report`: 다른 회사나 다른 기간의 행이 섞여도 그대로 돌려주던 것 (#30)
- `search_disclosures`: 중간 쪽이 비거나 같은 공시가 두 번 와도 전부 확인한 것처럼 답하던 것 (#24)
- `get_major_holdings`: 날짜 표기가 섞이면 최신 공시가 `limit` 에서 빠지던 것. 종료일만 주면 그날부터 3년을 거슬러 조회한다 (#29)
- 설치 안내와 한·영 도구 목록에 빠져 있던 도구 3개를 넣었다 (#28)

## [0.10.6] - 2026-12-26

### Changed

- `disclosure_anomaly`: 감사인이 한 번 바뀐 것의 배점을 20점에서 10점으로 낮췄다. 두 번 이상은 30점 그대로다. 주권상장법인은 6개 사업연도 연속 자유선임 뒤 지정 감사인으로 바뀌므로(외부감사법 제11조제2항) 한 번 바뀐 것은 정상인 경우가 많은데, 20점이면 그것만으로 관찰(15점 이상)이 됐다. 2022~2024년을 조회한 대기업 7곳 가운데 6곳이 여기에 해당했다

| 회사(2022~2024) | 0.10.5 | 0.10.6 |
| --- | --- | --- |
| 삼성전자, 셀트리온 | 20점 관찰 | 10점 이상 없음 |
| SK하이닉스, 현대자동차 | 30점 관찰 | 20점 관찰 |
| LG화학 | 45점 경고 | 35점 관찰 |
| 카카오 | 60점 경고 | 50점 경고 |
| NAVER(교체 없음) | 10점 이상 없음 | 10점 이상 없음 |

## [0.10.5] - 2026-12-26

@renovys 님의 PR 10건을 넣었다. 새 시험은 모두 0.10.4 코드에서 실패하고, 아래는 실제 OpenDART 응답으로 0.10.4 와 비교한 결과다.

| 호출 | 0.10.4 | 0.10.5 |
| --- | --- | --- |
| `get_financials` 카카오 2024, 기본 조회 | 65행(재무상태표만) | 93행(재무상태표와 포괄손익계산서) |
| `disclosure_anomaly` 삼성전자 2022~2024 의 감사인 | 세 해 모두 비어 있음 | 안진 → 삼정 → 삼정, 교체 1회 |
| `get_corporate_event` 네이버 2021~2024 timeline | 20건 모두 날짜 없음 | 20건 모두 날짜 있음, 최신순 |
| `get_xbrl` 삼성전자 2024 사업보고서, 현금흐름표의 첫 줄 | 기초자본(자본변동표) | 영업활동현금흐름 |
| `download_document` 현대자동차 2024 사업보고서 | 288,735자(본문 없음) | 1,268,912자 |
| `search_disclosures` `days=3, end="2024-06-05"` | 오류 [100] | 6월 2일~5일 조회 |

### Fixed

- `get_xbrl`: 현금흐름표 자리에 자본변동표가 나오던 것(역할 코드 5xx·6xx 가 서로 바뀌어 있었다). 보험·은행·증권사와 손익을 포괄손익계산서 하나로 낸 회사의 표가 빠지던 것도 고쳤다. 같은 합계가 여러 표에 나와도 하위 항목을 겹쳐 더하지 않고, 실제로 대조한 합계 수를 `validation_count` 로 돌려준다 (#13)
- `disclosure_anomaly`: 감사인과 강조사항을 응답에 없는 항목 이름으로 읽어 늘 비어 있던 것. 교체는 바뀐 횟수로 계산하고, `부적정`·`비적정` 을 적정으로 읽지 않는다. `자기주식처분결정` 도 자본 스트레스 공시로 본다 (#14)
- `get_corporate_event`: `mode="timeline"` 의 `date` 가 모두 빈 문자열이던 것. 결정일을 쓰고, 결정일이 없는 유형은 접수번호의 날짜를 쓴다 (#15)
- `search_disclosures`: `days` 를 오늘이 아니라 종료일에서 거꾸로 계산한다. 90일이 넘는 조회도 최신순으로 돌려주고 `limit` 은 오래된 쪽을 자른다. 중간 페이지가 실패하면 일부만 돌려주지 않고 오류를 낸다. `final_only` 와 preset 을 함께 주면 정정된 공시가 사라지던 것도 고쳤다 (#16)
- 응답 헤더만 오고 본문이 멈추면 도구 호출이 5분쯤 묶이던 것. 제한 시간(30초, ZIP 은 120초)을 본문을 다 읽을 때까지 적용한다 (#17)
- `download_document`: 글자로 쓴 꺾쇠(`<BGMI>`, `<60k €)`)나 짝이 어긋난 따옴표가 하나만 있어도 사업보고서 본문이 통째로 비던 것. 거래소 공시 앞에 스타일 문구가 섞이던 것도 고쳤고, 그래도 변환하지 못한 파일은 `warning` 으로 알린다 (#19)
- `get_financials`: 손익을 포괄손익계산서 하나로 낸 회사(카카오·SK하이닉스·은행)의 기본 조회에 손익이 빠지던 것. `IS` 가 없으면 `CIS` 를 넣는다 (#20)
- `insider_signal`·`get_major_holdings`: DART 가 최근 2년치만 주는데 그 전 기간을 "보고 없음" 이라고 답하던 것. 기간이 통째로 2년보다 앞이면 `signal: "no_data"` 로 답하고, 일부만 겹치면 안내를 덧붙인다 (#21)
- `buffett_quality_snapshot`: 1~3월에 `end_year` 없이 부르면 작년 사업보고서가 아직 없어 최근 연도가 함께 빠지던 것. 재작년을 기준으로 다시 조회한다 (#22)

### Added

- CLI: `korean-dart resolve <회사명>` 과 `korean-dart search <회사>` 가 동작한다. 결과 JSON 은 표준 출력으로, 진행 메시지와 오류는 표준 오류로 나간다 (#18)
- `disclosure_anomaly`: `auditor_change` 에 `note` 를 넣는다. 주권상장법인은 6개 사업연도 연속 자유선임 뒤 지정 감사인으로 바뀌므로(외부감사법 제11조제2항) 교체만으로는 이상 징후가 아닐 수 있다
- `search_disclosures`: 30쪽 상한이나 `limit` 으로 잘렸으면 `truncated: true`. `buffett_quality_snapshot` 비교표에 회사별 `years_observed`

### Changed

- `disclosure_anomaly`: 감사인이 읽히면서 점수가 오르는 회사가 많다(교체 1회 +20, 2회 이상 +30, 배점은 그대로). 삼성전자 2022~2024 는 0점 → 20점(관찰)이다
- `search_disclosures`: `all_pages` 가 정정공시를 기본으로 포함한다. 빼려면 `include_corrections: false`. preset 의 기본값(제외)은 그대로다
- `insider_signal`: `strongest_quarter` 는 가장 최근의 매수 분기가 아니라 매수자와 매도자 수의 차이가 가장 큰 분기다

## [0.10.4] - 2026-12-22

### Performance: 첫 기동 때 메모리와 시간 (#12, @ironfactory8684)

- `CORPCODE.xml` 을 통째로 문자열과 DOM 으로 만들지 않고, ZIP 에서 풀리는 대로 회사 하나씩 SQLite 에 넣는다. 만들어지는 `corp_code.sqlite` 는 내용과 구조가 0.10.3 과 같다

회사 12만 개짜리 합성 덤프로 0.10.3 과 비교:

| 항목 | 0.10.3 | 0.10.4 |
| --- | --- | --- |
| 적재 시간 | 2,817~3,818ms | 396~524ms |
| 최대 메모리 | 1,484~2,182MB | 328~331MB |

### Fixed

- 받은 덤프가 깨졌거나 비었을 때도 만료된 캐시로 계속한다. 전에는 내려받기에 실패했을 때만 그랬다
- 중간에 끊긴 덤프는 앞부분만 싣지 않고 오류로 끝낸다. `</list>` 가 없는 덤프는 레코드 하나가 64KB 를 넘으면 멈춘다

### Docs (@ImmortalWhiteIsBack)

- 영문 README 에 `npx -y korean-dart-mcp setup` 안내를 넣고 Node 최소 버전을 20.19.0 으로 바로잡음 (#10)
- `.env.example` 에서 코드가 읽지 않는 `DART_CACHE_DIR` 를 빼고 캐시 파일의 실제 위치를 적음 (#11)

### Security

- 하위 의존성 갱신: hono 4.13.28, @hono/node-server 2.1.13, cross-spawn 7.1.2, semver 7.8.6, vite 8.4.5(개발용). `npm audit` 5건(심각 2, 보통 3) → 0건
- kordoc `^4.26.4`. 도구 18개의 tools/list 는 0.10.3 과 바이트 단위로 같다. vitest 38건 통과

## [0.10.3] - 2026-10-26

### Security — 의존성 취약점 정리

- kordoc 3.x → 4.24.8. kordoc 3.x 가 끌고 오던 zod 3(GHSA-mrhx-c7xc-m3w5, zod 3 계열엔 수정판 없음)이 빠진다. `get_attachments` 가 쓰는 `parse()` 결과(`success`·`markdown`·`fileType`·`warnings`·`outline`·`metadata`)는 그대로다
- zod `^3.25.76 || ^4.0.0` → `^4.6.7`, 개발용 vitest 4.1.12, 하위 의존성은 `npm audit fix`
- `npm audit` 0건. 도구 18개 tools/list 는 0.10.2 와 바이트 단위로 같다. vitest 29건 통과

## [0.10.2] - 2026-10-18

### Fixed — `download_document` 가 실제 원문에서 재무제표 4종을 흘리던 것 (#3, @ahnbu)

0.10.0 의 #3 수정은 DART 웹 뷰어 HTML 픽스처로만 검증해, `download_document` 가 실제로 받는 OpenDART `document.xml` 에서는 재무제표가 여전히 빠졌다(뷰어 HTML 에는 아래 구조가 없다).

- **`<LIBRARY>` 를 통째로 버림**: 원문은 감사보고서·재무제표 4종(재무상태표·손익계산서·자본변동표·현금흐름표)을 `<LIBRARY>` 로 감싸는데, 이를 건너뛸 태그로 두었다. 일반 컨테이너로 변환한다 (`src/lib/dart-xml.ts`)
- **`<TE>` 를 표 칸으로 안 침**: 재무제표 본문 칸은 계정코드를 단 `<TE>` 라, TE 만으로 된 계정 행(매출액·영업이익 …)이 통째로 사라졌다
- **병합 칸(COLSPAN·ROWSPAN) 무시로 열 어긋남**: 머리 행(과목 | 제10(당)기 2칸 | 제9(전)기 2칸 → 3칸)이 본문 행(5칸)보다 좁아, 마크다운 뷰어가 넘치는 칸을 버리고 당기 금액이 전기 머리 밑에 섰다. 병합 칸을 격자로 펼쳐 덮인 칸은 빈칸으로 채운다

검증 — 실제 공시 원문 XML, 0.10.1 → 0.10.2:

| 문서 | 글 마디 | 마크다운에 없는 마디 |
| --- | --- | --- |
| 감사보고서 `20260406003197` (#3 보고 문서) | 1,176 | 433 → 0 |
| 삼성전자 2025 사업보고서 `20260310002820` 본문 | 49,599 | 15,838 → 0 |
| 같은 공시 첨부 2건 | 5,681 · 6,917 | 130 · 132 → 0 |

위 XML 4개의 본문 표 2,763개: 머리 행 칸 수 = 원문 `COLGROUP` 열 수 2,229 → 2,763, 칸 수가 머리와 어긋난 행 6,449 → 0. 회귀 테스트는 같은 공시의 OpenDART 원문 발췌 픽스처(`LIBRARY`·`TE`·병합 머리 칸)와 병합 칸 합성 표(vitest 29건).

### Changed

- 원문이 온전히 실려 큰 보고서의 마크다운이 길어졌다(삼성전자 사업보고서 ZIP 전체 약 64만 → 122만 자). 기본 `truncate_at`(100,000자)을 넘으면 앞부분만 오고 `truncated: true` 가 서므로, 뒷부분이 필요하면 `truncate_at` 을 올린다
- `get_attachments`: DART 접근 시 브라우저 UA 사칭을 없애고 `korean-dart-mcp/<version> (+저장소 URL)` 로 밝힌다. 뷰어·다운로드 경로가 robots.txt 제한 경로임을 도구 설명에 적고, 사용자가 지정한 공시 1건에만 쓰도록 안내

### Fixed — 설치·기동 (@renovys)

- 여러 클라이언트가 동시에 띄울 때 corp_code 캐시 재생성이 겹쳐 크래시 → 임시 파일 + 원자적 교체, 교체 실패를 삼키지 않음 (#4)
- DART 점검(status 800) 중 덤프 다운로드 실패가 미처리 거부로 서버를 종료시키던 것 (#8)
- 윈도우(MSIX 설치 Claude Desktop)에서 앱이 읽지 않는 경로에 설정을 쓰던 것과 문서의 옛 경로 (#7)
- `VERSION` 상수를 package.json 과 맞추고 어긋나면 시험이 잡는다 (#6)
- better-sqlite3 ^12.4.1 — node 22+ 윈도우 설치 실패 해소 (#5)

### Security

- 취약 의존성 lockfile 갱신(MCP SDK 1.32.1, fast-uri 3.1.8, ip-address 10.7.2 등)과 kordoc 경유 adm-zip·sharp overrides

## [0.10.1] - 2026-07-26

### Fixed

- **빌드 산출물에 테스트 파일이 섞여 배포되던 것**: `tsconfig` 가 `src/**/*` 를 통째로 컴파일해 `build/lib/dart-xml.test.js` 가 npm 패키지에 실리고, vitest 가 그 컴파일본까지 수집해(픽스처는 복사되지 않으므로) 실패했다. 테스트·픽스처를 빌드 대상에서 제외 (`tsconfig.json`)

## [0.10.0] - 2026-07-26

### Added — 커버리지 확장: DS006 증권신고서 · DS003 재무지표 · 범용 패스스루 (도구 15→18)

OpenDART 85개 op 전수 도달(이전 73 → 85). 자주 쓰는 영역은 enum 도구로, 나머지/미래 op 는 패스스루로.

- **`get_securities_filing`** — DS006 증권신고서 6종 enum(지분/채무/예탁·합병·분할·교환이전). 다중 group(일반사항·인수인·자금사용목적 등) 정규화. **6종 전부 실데이터 파싱 검증**(미래에셋·대한항공·썸에이지·한화에어로·Captivision·에스앤케이).
- **`get_financial_indicators`** — DS003 주요 재무지표(수익성·안정성·성장성·활동성). 1개사=`fnlttSinglIndx`, 2개사+=`fnlttCmpnyIndx`. `category=all` 이면 4분류 병렬 호출 후 병합. 지표×회사 **피벗 + 마크다운 표** 출력.
- **`dart_raw`** — 임의 op 범용 패스스루. **85개 + 미래 신규 op 100% 도달**. op 카탈로그·corp_code 형식 경고(아래 quirk 방어).
- `scripts/smoke-85ops.mjs` — 85개 op 전수 호출 스모크(실측 **85/85 PASS**).
- OpenDART quirk 방어: ① 결과 1건이 배열 대신 객체로 오는 경우(`toArray`), ② corp_code 오류 시 에러가 아니라 `status 013`(침묵 실패)로 오는 경우 → 힌트/경고로 가시화.

### Fixed — `download_document` 가 원문 일부를 조용히 흘리던 문제 (#3, @ahnbu)

- **ZIP 내 첨부 XML 누락**: 엔트리를 `files.find()` 로 **첫 XML 하나만** 변환했다. DART 는 첨부문서를 별도 XML 엔트리로 넣기 때문에(감사보고서 + 재무제표 등) 나머지가 조용히 사라지고, 사용자에겐 "원문 XML 에 있는 손익계산서 표가 마크다운 결과에 없다"로 보인다. 모든 XML 엔트리를 변환해 파일명 머리글과 함께 잇고 응답에 `files[]` 를 노출한다. 엔트리가 하나면 종전 출력 그대로 (`src/tools/download-document.ts`)
- **HTML 엔티티가 원문 그대로 노출**: DART 마크업은 HTML 계열이라 `&nbsp;` 로 칸을 맞추는데 XML 파서는 이를 미정의 엔티티로 보고 그대로 둔다 — 실제 공시 1건에서 **332회** 새어나와 표 셀이 `과&nbsp;&nbsp;목` 으로 실렸다. 파싱 전에 푼다 (`src/lib/dart-xml.ts`)

검증: 실제 공시(다원컴퓨팅 감사보고서 `20260406003197`) 본문 마크업 131KB 변환 — 재무상태표·손익계산서·자본변동표·현금흐름표·주석 전부 보존, 엔티티 누출 332 → 0.

### Added — 테스트 인프라

- vitest 도입. 실제 공시 발췌 픽스처 기반 `dart-xml` 회귀 테스트 5건 — 재무제표 표가 통째로 사라지면 CI 에서 잡힌다.

## [0.9.3] - 2026-06-11

### Changed — kordoc 2.4.0 → 3.0.0 (첨부 파서 엔진 업그레이드)

공시 첨부(HWP/HWPX/PDF/DOCX/XLSX → 마크다운, `get_attachments` extract 모드) 파싱 엔진 kordoc을 v3.0.0으로 업그레이드. API 변경 없음(`parse()` 그대로).

- HWPX 텍스트 재현율 99.998%, 표 구조 정확일치 100% (중첩표 포함) — 재무제표·사업보고서류 표 추출 품질 향상
- 환각률(phantom) 0.006%, PDF consensus coverage 99.16%
- HWP5 BinData 이미지 추출, 한컴 PUA 기호 매핑, 머리말/각주/하이퍼링크 처리 강화

## [0.9.2] - 2026-04-19

설치 경험 개선. 한 줄 마법사로 macOS / Linux / Windows 모두 대응.

### Added
- **`npx -y korean-dart-mcp setup`** — 대화형 설치 마법사. OpenDART 인증키 입력 → 8개 AI 클라이언트 자동 감지 (Claude Desktop / Claude Code / Cursor / VS Code / Windsurf / Gemini CLI / Zed / Antigravity) → 설정 파일 자동 패치. `[감지됨]` 배지로 실제 설치된 클라이언트 구분.
- **Windows `cmd /c npx` 자동 래핑** — Windows 에선 `command: "cmd"`, `args: ["/c", "npx", ...]` 로 자동 생성. Claude Desktop 이 `.cmd` 확장자를 해석하지 못해 `npx not found` 나던 이슈 원천 차단.
- **README 상단 "30초 설치" 섹션** — 수동 JSON 편집 없이 설치하도록 가장 눈에 띄는 위치에 마법사 소개.

## [0.9.1] - 2026-04-18

프로덕션 publish 직전 보안·품질 하드닝. 기능 변경 없음, API 완전 호환.

### Security
- **ZIP Slip 방어** (`safeUnzipToDisk`): `get_xbrl format=raw` 에서 `out_dir` 밖으로 탈출하는 엔트리 경로(`..`, 절대경로, Windows 드라이브, `\0`) 를 거부. 이전에는 악성 ZIP 이 `../../../authorized_keys` 같은 경로로 임의 파일 쓰기 이론적으로 가능.
- **ZIP Bomb 방어** (`safeUnzipToMemory` / `safeUnzipToDisk`): 모든 yauzl 사용처 5곳을 공용 헬퍼로 통합. 기본 한도 총 200MB · 엔트리당 100MB · 엔트리 5000개. 10KB ZIP 이 수 GB 로 해제되는 OOM 크래시 방지. corp_code 전량 덤프 경로는 300MB 로 상향.
- **HTTPS 강제**: DART 뷰어 HTML 스크래핑(`get_attachments`) 의 origin 을 `http://dart.fss.or.kr` → `https://` 로 교체. MITM 시 악성 첨부 URL 주입 방어.
- **chunks 상한**: `search_disclosures` 자동분할이 `bgn=1900-01-01` 같은 악의·실수 입력에서 수천 chunks 로 폭발하지 않도록 40 chunks(≈10년) 상한.

### Quality
- **재귀 depth 가드** (xbrl-parser `visit()`): 비정상 presentation taxonomy 의 stack overflow 방어 (MAX_DEPTH=100).
- **parseWarnings** (`XbrlData`): DOM 파싱 에러가 누적됐는데 fact 가 0건이면 `parseWarnings` 로 노출. "데이터 없음" vs "파싱 실패" 혼동 해소.

### Internal
- **신규**: `src/utils/safe-zip.ts` — `safeUnzipToMemory` / `safeUnzipToDisk` 공용 헬퍼.
- `get-xbrl.ts`, `get-attachments.ts`, `download-document.ts`, `xbrl-parser.ts`, `corp-code.ts` 의 중복 yauzl 루프를 공용 헬퍼로 리팩터.

## [0.9.0] - 2026-04-18

XBRL 본격 taxonomy 파싱 + search 90일 자동분할 + insider/anomaly 요약문.

### Added
- **`get_xbrl` `format="markdown_full"`**: presentation linkbase(`*_pre.xml`) 기반 **전체 계정 + 계층 구조**, calculation linkbase(`*_cal.xml`) 기반 **합산 검증**. 기존 `markdown` 모드의 whitelist 50태그 대비 BS 50+ / IS 15+ / CF 10+ 모든 공시 계정을 반영. 업종별 택소노미 (금융지주 `DX2xx` / 보험 등) 에 자동 대응.
  - role 코드 자동 분류: `D210xxx`=BS, `D310xxx`=IS, `D410xxx`=CI, `D610xxx`=CF. 접미 `00`=연결/`05`=별도.
  - 계산 검증(`validations`): calculation linkbase 의 `summation-item` 관계로 부모=합산자식 비교. 0.1% 이상 or 5원 이상 차이만 보고.
  - 라벨 depth 마크다운 들여쓰기 (`&nbsp;` × 2 × depth).
- **`search_disclosures` 90일 자동 분할**: `corp_code` 미지정 + 기간 90일 초과 시 90일 청크로 자동 분할 → OpenDART 의 "전체시장 3개월 제약" 우회. 응답에 `chunks` 필드 노출 (단일 청크는 생략).
- **`insider_signal.summary_text`**: 한국어 3~4문장 자동 요약 (보고건수·고유매수자/매도자·순증감·cluster 시그널·최강분기).
- **`disclosure_anomaly.summary_text`**: 한국어 요약 (점수·verdict·정정공시·감사인교체·비적정의견·자본스트레스 핵심지표).
- **scripts/field-test-v0_9.mjs** — 신규 5 시나리오 (XBRL full × 일반/금융, 자동분할, 2개 요약문).

### Fixed
- XBRL role regex: `role-D210000` 은 `D(\d)\d{4}(\d\d)` 로는 매칭 실패 — 6자리 role 코드 기준으로 `D(\d)\d{3}(\d\d)` + `DX?` (금융지주 prefix) 로 교정.

### Verified (45/45 PASS)
- smoke-v0_7_1.mjs: 9/9 (v0.7.1 핫픽스 회귀 없음)
- field-test-v0_8.mjs: 28/28 (15 도구 전체 시나리오)
- test-xbrl-markdown.mjs: 3/3 (whitelist 모드 삼성/LG/SK)
- field-test-v0_9.mjs: 5/5 (full 모드 + 금융지주 + auto-split + summary_text × 2)

## [0.8.0] - 2026-04-18

XBRL 마크다운 변환 + concurrency 옵션화 + 필드테스트 안정화.

### Added
- **`get_xbrl` format=markdown 모드**: instance document 파싱 → BS/IS/CF 3개 표를 **당기·전기·전전기 3열** 로 마크다운 생성. whitelist 기반 약 50 태그 (ifrs-full + K-IFRS dart). 연결/별도 선택. lab-ko.xml primary role 라벨 + `KO_FALLBACK` 내장 매핑. 6MB XBRL → **~8KB 마크다운 (~99% 절감), ~500ms**.
  - 본격 taxonomy/계층/계산관계 파싱은 v0.9.0 에서 추가 예정.
  - format 기본값은 `"raw"` 유지 → 기존 ZIP 해제 플로우 완전 호환.
- **`search_disclosures` concurrency 파라미터** (1–10, 기본 5). 벤치 결과: concurrency=10 에서 **6.73× 빠름** (24.5s → 3.6s), rate limit 에러 없음, 동일 결과.
- **scripts/field-test-v0_8.mjs** — 15 도구 × 28 실전 시나리오 자동 회귀 테스트.
- **scripts/bench-concurrency.mjs** — 1/3/5/7/10 단계별 × 3 trial 측정.
- **scripts/test-xbrl-markdown.mjs** — 삼성·LG·SK 대형 3사 × 연간 XBRL 변환 검증.
- **README-EN.md** — 영문권 독자용 (DART/EDGAR 비유, corp_code/rcept_no 용어 설명).

### Fixed
- **`resolve_corp_code` 숫자 코드 직접 매칭**: 6자리 종목코드(예 `005930`) 또는 8자리 corp_code 를 넘기면 `resolver.byStockCode`/`byCorpCode` 경로로 즉시 매칭. 기존에는 LIKE 검색만 시도해 숫자 코드는 0건 반환.

### Verified
- field-test-v0_8.mjs: **28/28 PASS** (resolver alias / 3종 포맷 download / XBRL / 29 periodic sections / 36 event timeline / insider cluster / anomaly score / buffett 비교 모두 정상)
- XBRL 마크다운: 삼성 자산 455.9조·영업수익 258.9조 / LG 자산 60.2조 / SK 자산 100.3조 (3사 ×  당기·전기·전전기 3열 완결)
- smoke-v0_7_1.mjs 9/9 PASS (기존 핫픽스 회귀 없음)

## [0.7.1] - 2026-04-18

Critical 6건 핫픽스 — 응답 사이즈 폭발 + 파서 에러 방어.

### Fixed
- Resolver alias: "네이버" → NAVER 본체, "현대차" → 현대자동차 본체 (한글 약칭 우선).
- dart-xml errorHandler: 사업보고서 markdown 변환 시 malformed XML 에서 throw 안 함.
- get_financials full sj_div 기본 필터: BS+IS 만 반환 (전체 대비 응답 ~70% 절감).
- get_major_holdings 기간+limit 기본값: 최근 3년, majorstock 50 / elestock 200 limit.
- insider_signal reporters_topn 기본 5: 분기별 reporters 명단 컷.
- get_attachments outline_max_items 기본 50: 사업보고서 outline 수천 행 → 50 행 컷.

## [0.7.0] - 2026-04-18

도구 **18 → 15** 통폐합 + 페이지 병렬화. LLM 컨텍스트 절약과 선택 혼란 감소.

### Merged (3 도구 제거)
- **`get_full_financials` → `get_financials`**: `scope: "summary" | "full"` enum 으로 통합. summary 는 단일/다중사 자동, full 은 단일사 전체 재무제표(fs=consolidated/separate).
- **`quality_compare` → `buffett_quality_snapshot`**: `corps: string[]` (1~10). 1개면 시계열+체크리스트, 2+면 기업별 스냅샷 + 5지표 랭킹. 기업별 병렬 실행.
- **`list_recent_filings` → `search_disclosures`**: `preset` 파라미터로 22 프리셋 흡수. preset 또는 `all_pages: true` 지정 시 배치 모드.

### Performance
- **`search_disclosures` 페이지 병렬화**: 1페이지로 total_page 확인 후 2~N 페이지 `Promise.all` (동시성 5). 기존 `list_recent_filings` 30일 배치 30~50초 → **~17초** (2~3배 개선).
- rate limit 고려해 동시성 5 로 제한 (DART 권고 1,000 req/min 내).

### 설계 노트
- 합성 래퍼(get_shareholders, get_executive_compensation, get_major_holdings) 와 애널리스트 프레임(insider_signal, disclosure_anomaly) 은 **유지**. 파라미터 셋이 너무 달라 enum 분기 시 오히려 혼란.
- `download_document` 와 `get_attachments` 는 접근 경로(표준 API vs 뷰어 스크래핑) 다름 → 유지.

### Verified
- `search_disclosures` 3 모드 (page/preset/all_pages) 전수 통과
- `get_financials` summary(단일/다중)·full(단일 OK, 다중 에러로 가드)
- `buffett_quality_snapshot` corps=1 snapshot / corps=3 compare+rankings 모두 정상
- 총 **15 도구** 실 DART API 검증 완료

## [0.6.0] - 2026-04-18

배치·비교 편의 — 2개 신규 도구 (17, 18번).

### Added
- **`list_recent_filings`** (17번째): 22개 공시 프리셋(자기주식 취득/처분, CB/BW/EB 발행, 유상증자, 합병/분할, 5% 대량보유, 사업/반기/분기보고서, 감사보고서, 정정공시, 부실/소송 등) 으로 최근 N일 공시 빠르게 배치 조회. `search_disclosures` 의 고수준 래퍼 — LLM 이 pblntf_ty + report_nm 키워드 조합을 매번 조립하는 실수 방지.
- **`quality_compare`** (18번째): 기업 2~10개의 N년 퀄리티 지표(ROE·부채비율·매출/순이익 CAGR·버핏 체크리스트 통과 수) 병렬 수집 + 지표별 순위. 내부적으로 `buffett_quality_snapshot` 재활용.

### Verified
- 최근 30일 `treasury_buy` 62건, `cb_issue` 92건, `merger` 17건, `large_holding_5pct` 3000+ 정상 수집·필터
- 삼성전자/SK하이닉스/LG전자 5년 비교: SK하이닉스 ROE 12.86%·순이익 CAGR 45.37%·3/4 통과, 삼성전자 저부채 29.94%·안정, LG전자 D/E 140%·0/4

## [0.5.0] - 2026-04-18

원문 커버리지 확장 — 거래소공시 graceful 처리, DART XML → 마크다운 파서, ZIP 재귀 파싱.

### Added
- **DART XML → 마크다운 파서** (`src/lib/dart-xml.ts`): DART 전용 XML 마크업(`dart4.xsd`)을 자체 파싱해 heading·테이블 보존된 마크다운으로 변환. `@xmldom/xmldom` 기반.
- **`download_document` format 파라미터**: `markdown` (기본) / `raw` / `text`. 기존 raw XML 텍스트만 반환에서 확장 — LLM 이 사업보고서 원문을 헤딩·표 구조로 바로 읽음.
- **`get_attachments` ZIP 재귀 파싱**: ZIP 첨부를 `zip_index` 지정으로 내부 파일 kordoc 파싱. XBRL ZIP 은 `get_xbrl` 로 안내.
- **`get_attachments` 거래소공시 graceful 처리**: `pblntf_ty=I` 일부 공시는 DART 뷰어에 `dcm_no` 내재되지 않음 → `supported: false` + `unsupported_reason` + 대안 도구 제안으로 명확한 실패. throw 없이 LLM 이 바로 폴백 가능.

### Verified
- 삼성전자 자기주식 결정 공시 원본 31k 자 → 마크다운 1.9k 자 (heading·테이블 보존)
- 거래소공시 `20241223800004` → `supported: false, reason: 뷰어에 dcm_no 없음, 대안: download_document`
- XBRL ZIP extract → `get_xbrl` 안내 메시지 반환

### 설계 노트
- DART XML 파서는 완전판이 아님. 주요 태그 (`SECTION-n`, `TITLE`, `TABLE`, `P`, `TABLE-GROUP`, `PGBRK`) 만 대응. 병합 셀(COLSPAN) 은 마크다운 포맷이 지원 안해 무시.
- 거래소공시(pblntf_ty=I 일부) 는 구조적으로 첨부 접근 불가 — OpenDartReader 도 동일 한계.

## [0.4.0] - 2026-04-18

첨부파일 마크다운화 — kordoc 엔진 통합. DART 뷰어 스크래핑으로 첨부파일 접근.

### Added
- **`get_attachments`** (16번째 도구): 공시 첨부파일(HWP/HWPX/PDF/DOCX/XLSX)을 목록 조회하거나 마크다운으로 추출. 두 모드:
  - `mode="list"` — 첨부 목록만 (파일명·download_url·format 힌트). 빠르고 가벼움.
  - `mode="extract"` — 지정 파일 다운로드 + kordoc.parse() → 마크다운 반환. `filename` 또는 `index` 로 지정. `truncate_at` 으로 상한.
- DART 뷰어 HTML 스크래핑 패턴: `/dsaf001/main.do?rcpNo=...` → `node['dcmNo']` 추출 → `/pdf/download/main.do?rcp_no=&dcm_no=` → 첨부 테이블 파싱.

### 의존성 추가
- **`kordoc` ^2.4.0** — HWP/HWPX/PDF/DOCX/XLSX → 마크다운 통합 엔진 (korean-law-mcp 와 공유)
- **`pdfjs-dist` ^4.10.38** — kordoc 의 PDF 파싱용 peer dep (DART 공시 첨부 중 PDF 가 다수)

### Verified
- 삼성전자 사업보고서(2024.03.12) → PDF 본문 추출 921,998 자 (3.7s, 2.2MB PDF → 마크다운)
- 주요사항(자기주식취득결정 정정), 기타공시(사외이사 신고) 첨부 목록 조회 OK
- 한계: 거래소공시(`pblntf_ty=I` / rcept_no 뒷 3자리가 800 계열) 일부는 뷰어 구조 달라 dcm_no 추출 실패 — 에러 메시지로 가이드

### 설계 노트
- OpenDART 표준 API 에는 첨부파일 직접 엔드포인트가 없음. OpenDartReader 도 동일 뷰어 스크래핑 방식 — 사실상 업계 표준.
- HWP/PDF 원본을 LLM 이 직접 읽을 수 있게 됨 → 원본 공시 본문·증빙자료까지 분석 범위 확장.

## [0.3.0] - 2026-04-18

P2 릴리스 — **15/15 도구 완성**. 3종 킬러 분석 도구로 기존 Python 래퍼 대비 차별화.

### Added (합성 래퍼 4개)
- **`get_shareholders`**: 지배구조 4개 섹션(최대주주·변동·소액주주·주식총수)을 1회 호출로 병렬 수집. `get_periodic_report` 4회 대비 1/4 왕복.
- **`get_executive_compensation`**: 임원 보수 6개 섹션(전체·5억 이상 개인별·상위 5인·미등기·주총 승인·유형별)을 1회 합성.
- **`get_major_holdings`**: DS004 2개 엔드포인트(`majorstock` 5%룰 + `elestock` 임원·주요주주 본인 보유) 합성.
- **`get_corporate_event`**: DS005 **36종 이벤트 enum**. `mode="single"` (단일 조회) / `mode="timeline"` (자본 관련 이벤트 전체 병렬 → 날짜순 통합) 듀얼 모드.

### Added (킬러 분석 도구 3개)
- **`insider_signal`**: 임원·주요주주 거래(`elestock`)를 **매수/매도 클러스터로 집계**. 분기 단위 N명 이상 같은 방향이면 `buy_cluster` / `sell_cluster` 시그널. 워렌 버핏 식 "경영진이 본인 돈으로 매수하는가" 프레임을 데이터로 제공.
  - 검증 사례: 삼성전자 2023-2024 기간 `reports=134, unique_buyers=103 vs sellers=4 → strong_buy_cluster`
- **`disclosure_anomaly`**: 정정공시 비율 + 감사인 교체 + 감사의견 비적정 + 자본 스트레스를 교차해 **0-100 risk score + verdict (clean/watch/warning/red_flag)** 산출. 회계 신뢰도 조기경보.
- **`buffett_quality_snapshot`**: N년치 재무를 `fnlttSinglAcnt` N/3 호출로 수집 → **ROE·영업이익률·부채비율 시계열 + 매출/순이익 CAGR** + 버핏 체크리스트 4종(consistent ROE / low debt / growing revenue / growing earnings) 판정.
  - 검증 사례: 삼성전자 최근 6년 `avg_roe=10.26%, 3/4 통과`

### 차별화 포인트
- 기존 Python 래퍼(OpenDartReader/dart-fss)는 raw 테이블만 반환. 본 버전은 raw 를 **LLM 이 스토리로 해석 가능한 분석 프레임**으로 가공해 제공. "재무 데이터 nomenclature"가 아니라 "애널리스트 프레임" 레벨.

### Fixed
- `insider_signal` 기간 필터 버그: `elestock.rcept_dt` 가 `YYYY-MM-DD` 포맷인데 `YYYYMMDD` 만 받던 문제 → 양쪽 정규화
- `get_corporate_event` timeline 날짜 변환: `YYYY-MM-DD` 입력도 수용

### Verified
- 삼성전자 / LG에너지솔루션 대상 실 DART API 호출로 7개 신규 도구 전수 검증 (`scripts/smoke-p2.mjs`)

### 의존성
- 신규 추가 없음 (기존 `zod` + `fetch` 만 사용)

## [0.2.0] - 2026-04-18

P1 릴리스 — 8/15 도구 완성. enum 압축 핵심 도구 `get_periodic_report` 포함.

### Added
- **`get_full_financials`**: 전체 재무제표(BS/IS/CF/CIS/SCE 수백 행). `fs` 로 연결(CFS)/별도(OFS) 선택.
- **`download_document`**: 공시 원문 XML(DART 전용 마크업) ZIP 해제 → UTF-8 텍스트. 대형 보고서 `truncate_at` 절단 (기본 10만 자).
- **`get_xbrl`**: XBRL 원본 ZIP 을 `~/.korean-dart-mcp/xbrl/{rcept_no}_{reprt_code}/` 로 해제. 파싱 없이 원본 경로 반환 — Claude 가 직접 파일 업로드해 임의 집계하는 패턴 지원.
- **`get_periodic_report`**: 사업보고서 29개 섹션(주주·임직원·보수·감사인·배당·자기주식·채권·자금사용 등)을 `report_type` enum 단일화. OpenDartReader 매핑 기반.
- `iconv-lite` 의존성 추가 (원문 XML 의 EUC-KR 인코딩 대응 예비)

### Fixed
- `DartClient.getZip` 가 DART 에러 응답(JSON/HTML)을 ZIP 으로 받아 파싱 실패하던 문제 — PK 매직 넘버 검사 + JSON 에러 파싱 추가
- `get_xbrl` 엔드포인트 `xbrl.xml` → `fnlttXbrl.xml` 로 수정

### Verified
- 삼성전자 2023 사업보고서 원문 6MB XML 정상 추출, XBRL 8개 파일(.xbrl/.xsd/lab/pre/cal/def) 총 20MB+ 정상 해제
- `get_periodic_report` 로 배당·최대주주·회계감사 섹션 교차 검증 완료

## [0.1.0] - 2026-04-18

초기 릴리스 — P0 MVP. 4개 도구 + corp_code 자동 해결.

### Added
- **corp_code 자동 해결**: 서버 기동 시 OpenDART `corpCode.xml` 전량(≈11.6만 건)을 내려받아 SQLite 에 선적재. 24시간 TTL, `~/.korean-dart-mcp/corp_code.sqlite` 캐시. 회사명·6자리 종목코드·8자리 corp_code 어느 것으로 넘겨도 자동 해석.
- **`resolve_corp_code`**: 회사명 → 후보 리스트 (상장사 / 완전일치 / 짧은 이름 순)
- **`search_disclosures`**: DART 공시 목록. 10개 공시유형 `kind` enum(periodic/major/issuance/holdings/audit/…), 기본 최근 3개월 자동.
- **`get_company`**: 기업 개황 (업종·대표자·설립일·홈페이지 등)
- **`get_financials`**: 단일사 → `fnlttSinglAcnt`, 다중사(≥2) → `fnlttMultiAcnt` 자동 분기. 보고서 종류 `q1/half/q3/annual` enum.

### Architecture
- zod 스키마 → JSON Schema 자동 변환 (`z.toJSONSchema({ io: "input" })`) — `default()` 필드는 required 에서 제외되어 MCP 클라이언트 호환성 향상
- 도구별 파일 분리 (`src/tools/<tool>.ts`), 공용 유틸은 `_helpers.ts` 로
- MCP 서버가 첫 툴 호출 직전까지 `resolver.init()` 프라미스를 대기 — 기동 지연 없이 첫 요청만 ≤5s 초기화 비용

### Security
- `.env.example` 에서 실제 API 키 제거 (placeholder 만 유지), 실제 키는 `.env` 로 이전 (`.gitignore` 이미 포함)

### 미구현 (P1 예정)
- `download_document`, `get_full_financials`, `get_xbrl`, `get_periodic_report`
