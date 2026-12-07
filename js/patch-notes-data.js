"use strict";

// トップと履歴専用画面で内容が食い違わないよう、表示に依存しない変更履歴を単一の正本として提供する。
// type 規約:
//   release / feature / fix … トップ最新5件と詳細ページの両方
//   improvement … インフラ・内部改善など。詳細ページのみ（トップ非表示）
window.PATCH_NOTES = Object.freeze([
  {
    date: "2026-12-07",
    type: "fix",
    title: "終了済み・未閉室の卓でもセッションルームログを開けるようにした",
    detail: "ログ閲覧時の includeSystem を部屋 closed のときだけ付けるよう修正。卓 done・部屋 open のままでは 400 になっていた問題を解消する（system 目印は closed 時のみ）。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "終了後のセッションルームログを見返せるようにした",
    detail: "卓詳細の「セッションルームのログを見る」から部屋ページを読み取り専用で開く。判定のみフィルター・続き読み込み・場面切替の目印表示に対応。進行中の卓ではログを出さず部屋へ誘導する。"
  },
  {
    date: "2026-12-07",
    type: "fix",
    title: "未移行キャラの部屋スナップショット SAN 最大値にクトゥルフ神話技能を反映",
    detail: "character_status_params が無いキャラのフォールバックで character_skills を読み、SAN 最大値を 99−《クトゥルフ神話》にする。シート側の character_status_params は作らない。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "セッションルーム画面を追加した",
    detail: "tools/session-room から卓の部屋を開ける。フローティングチャット・ステータスアイコン・シーン切替／画像・サーバー側ダイス・Realtime 同期に対応。卓詳細の「部屋を開く／ログを見る」から入る。正気度パレットは CC<={SAN}。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "セッションルームのシーン背景を R2 にアップロードできるようにした",
    detail: "POST/DELETE /api/session-scenes/image で GM が open 中の部屋に PNG/JPEG/WebP（圧縮後 10MB）を保存する。キーは scenes/ 配下、スナップショットは image_url を返す。部屋画面の選択 UI は後続チケット。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "セッションルームでサーバー側 CoC ダイスを振れるようにした",
    detail: "POST /api/session-dice-rolls で CC/CCB/CCP と汎用式をサーバー側で判定する。乱数は WebCrypto、秘匿結果は GM のみ。部屋のチャットパレット UI は後続チケット。"
  },
  {
    date: "2026-12-07",
    type: "improvement",
    title: "セッションルーム基盤を決定版定義へ揃えた",
    detail: "資料メッセージ・隠し system・シーン切替 RPC・close 終端・発言 2000 字・ステータス membership など Issue #19 の必須修正と命名統一を反映した。部屋画面・ダイス UI は後続チケット。"
  },
  {
    date: "2026-12-07",
    type: "fix",
    title: "ステータス／パラメータと能力値ミラーの同期を整理した",
    detail: "編集可能パラメータの正本を character_status_params に揃え、attributes 保存で既存 params を洗い替えないようにしました。パラメータ削除は attributes へ伝播し、同期時に感情値を null で潰しません。"
  },
  {
    date: "2026-12-07",
    type: "fix",
    title: "派生ステータス再計算で現在値をクランプしない",
    detail: "能力値変更時の再計算で、HP 等は符号付きの減った量を維持し、SAN／共鳴は現在値を触らず最大値だけ更新します。最大値超過や負の現在値も保存・再計算で潰しません。"
  },
  {
    date: "2026-12-07",
    type: "fix",
    title: "クトゥルフの SAN 最大値を神話技能連動にした",
    detail: "CoC6/CoC7 の SAN 最大値を「99−クトゥルフ神話技能」で計算するよう直しました。技能が無い場合は 0 扱いです。現在値の初期値は従来どおり POW 基準で、最大値を超えません。"
  },
  {
    date: "2026-12-07",
    type: "improvement",
    title: "セッションルーム用の Room／Scene／Message 基盤を追加した",
    detail: "卓と1対1のセッションルーム表と、参加者のみ読取・秘匿結果は GM のみの権限を用意した。部屋画面・ダイス UI は後続チケット。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "クトゥルフ能力値カードに SAN を出す",
    detail: "キャラ詳細の能力値／パラメータ欄で、CoC6/CoC7 かつ character_status_params に SAN があるときだけ SAN（現在／最大）を末尾に表示します。未保存の場合は POW から作りません。"
  },
  {
    date: "2026-12-07",
    type: "feature",
    title: "キャラに汎用ステータス／パラメータを追加した",
    detail: "キャラクター詳細で、ラベル自由のステータス（現在値・最大値）とパラメータを追加・削除・編集できます。クトゥルフの HP/MP/SAN・能力値は登録時または初回表示で自動移行し、能力値変更時は派生ステータスの最大値を再計算します。"
  },
  {
    date: "2026-12-06",
    type: "fix",
    title: "ホーム下部の新着コメント・新着感想を復元した",
    detail: "ホーム下部に新着コメントと新着感想をそれぞれ最新5件ずつ表示するよう戻しました。ネタバレ感想は本文を出さず、感想ページへの案内だけを出します。"
  },
  {
    date: "2026-12-06",
    type: "improvement",
    title: "フロント資産のキャッシュずれを防ぐ",
    detail: "デプロイごとに JS/CSS の参照 URL に版を付け、古い utils.js などが残ってシステム選択肢が古くなるのを防ぎます。"
  },
  {
    date: "2026-12-06",
    type: "feature",
    title: "マーダーミステリーを登録できるようにした",
    detail: "キャラクターとシナリオの新規登録で、システムにマーダーミステリー（MMG）を選べます。能力値・技能の専用入力はこの時点ではありません。"
  },
  {
    date: "2026-12-06",
    type: "improvement",
    title: "システム選択にマーダーミステリーを揃えた",
    detail: "シナリオ新規登録・編集、キャラクター新規登録・編集、部活外シナリオ追加のプルダウンで、マーダーミステリーを選べるようにしました。"
  },
  {
    date: "2026-12-06",
    type: "feature",
    title: "卓からDiscordチャンネルを作れるようにした",
    detail: "卓作成時にDiscordチャンネルを作れます。"
  },
  {
    date: "2026-12-06",
    type: "feature",
    title: "Discordからセッション予定を追加できるようにした",
    detail: "Discordの /session で、卓名の候補と開始日時の候補を選んで特設サイトへ開催予定を追加できます。"
  },
  {
    date: "2026-12-01",
    type: "feature",
    title: "主要画面の操作を使いやすくした",
    detail: ""
  },
  {
    date: "2026-11-30",
    type: "feature",
    title: "人気投票 開幕‼️",
    detail: "人気投票開幕‼️"
  },
  {
    date: "2026-11-25",
    type: "improvement",
    title: "システム選択にソード・ワールド2.5を揃えた",
    detail: "シナリオ新規登録・編集、キャラクター新規登録、部活外シナリオ追加のプルダウンで、ソード・ワールド2.5を選べるようにしました。"
  },
  {
    date: "2026-11-10",
    type: "improvement",
    title: "システムの表示名をサイト全体で揃えた",
    detail: "一覧カード、詳細、プレイヤーページ、投票などで、CoC6／CoC7／SW2.5がクトゥルフ神話TRPG／新クトゥルフ神話TRPG／ソード・ワールド2.5と出るようにしました。絞り込みの保存値は略称のままです。"
  },
  {
    date: "2026-11-10",
    type: "fix",
    title: "セッションとシナリオのシステム絞り込み表示を揃えた",
    detail: "セッション一覧とシナリオ一覧のシステム絞り込みで、クトゥルフ神話TRPGと新クトゥルフ神話TRPGがキャラクター一覧と同じ名称で出るようにしました。"
  },
  {
    date: "2026-11-10",
    type: "feature",
    title: "ソード・ワールド2.5を登録できるようにした",
    detail: "キャラクターとシナリオの新規登録で、システムにソード・ワールド2.5（SW2.5）を選べます。能力値・技能の専用入力はこの時点ではありません。"
  },
  {
    date: "2026-11-06",
    type: "feature",
    title: "予定の入力状況を表で確認できるようにした",
    detail: "スケジュール画面で、その他の操作の「入力状況」または予定比較の実行時に、表示月の未入力／入力済／入力完了を小さな表で確認できます。広い画面ではカレンダーの右に、狭い画面では下に出ます。"
  },
  {
    date: "2026-11-06",
    type: "improvement",
    title: "2か月より前の空き予定を毎月消すようにした",
    detail: "毎月1日（日本時間）に、2か月前の月末以前の空き入力を削除します。開催セッションは消しません。Workerの再デプロイ後に有効です。"
  },
  {
    date: "2026-11-06",
    type: "feature",
    title: "予定の初期値に「-」を追加した",
    detail: "予定の一括入力とカレンダーで、○△×の前に未入力の「-」が見えるようにしました。予定比較では「-」は不可ではなく未入力として扱います。"
  },
  {
    date: "2026-11-02",
    type: "improvement",
    title: "Flutterの直近予定にセッション名と卓名を出した",
    detail: "ホームの直近予定は、卓名とセッション名の両方を表示します。セッション名は卓の中で回を区別する名前です。"
  },
  {
    date: "2026-11-02",
    type: "improvement",
    title: "Flutterのホーム予定を月間カレンダーにした",
    detail: "ログイン後のホーム予定を、日付の縦一覧から本体と同じ月間カレンダーに変えました。未入力の日は赤、自分のセッションはマス内に表示します。"
  },
  {
    date: "2026-11-02",
    type: "improvement",
    title: "Flutterに感想・観戦・募集管理・なりチャを足した",
    detail: "採用方針に合わせ、ホームの個人ダッシュボードと予定照合を外しました。新着感想、感想一覧、観戦希望、募集主の操作、なりチャを追加しました。"
  },
  {
    date: "2026-11-02",
    type: "improvement",
    title: "無効なテーブルへのRLS有効化はしない方針にした",
    detail: "所有者列が空の既存データがあるため、RLSが無効なテーブルを有効化する作業は行いません。すでに有効なテーブルはそのままです。書込みの確認はAPI側で続けます。"
  },
  {
    date: "2026-11-02",
    type: "improvement",
    title: "正規化完了後のドキュメントとセキュリティ確認を更新した",
    detail: "配列列は削除済みである旨に文書を揃えました。公開APIの煙テストと、Dashboardのポリシー確認を記録しました。業務テーブルのRLSはまだ有効化していません。"
  },
  {
    date: "2026-10-31",
    type: "feature",
    title: "マップ作成で細い壁・移動・テキスト・机と棚の拡大ができるようにした",
    detail: "背景を白にし、太い壁に加えて細い壁を描けるようにしました。置いた家具は選んで移動でき、テキストも置けます。机と棚はドラッグで大きくできます。"
  },
  {
    date: "2026-10-31",
    type: "feature",
    title: "マップ作成ツールを追加した",
    detail: "Tools に、方眼紙へ壁を描き机・椅子・棚・ベッドを置いてマップ画像（PNG）を作るツールを追加しました。ログイン不要で、処理は端末内です。"
  },
  {
    date: "2026-10-27",
    type: "feature",
    title: "感想をログインなしでも閲覧できるようにした",
    detail: "通過者限定の閲覧制限を外しました。ネタバレはこれまでどおりクリックするまで本文を隠します。投稿には Discord ログインと名簿連携が必要です。"
  },
  {
    date: "2026-10-27",
    type: "improvement",
    title: "年末人気投票ページを開発中",
    detail: "他ページからはまだリンクしていません。"
  },
  {
    date: "2026-10-27",
    type: "improvement",
    title: "トップの告知を年末人気投票の案内に更新した",
    detail: "ホーム上部の告知を、12/1〜12/31の人気投票（キャラ・シナリオは投票、セリフは公募）の案内に差し替えました。"
  },
  {
    date: "2026-10-20",
    type: "feature",
    title: "トップに新着感想を表示するようにした",
    detail: "ホームに最新5件の感想を載せました。ネタバレありは本文を出さず「ネタバレを含む感想です」のリンクだけにし、内容は感想ページで確認します。"
  },
  {
    date: "2026-10-20",
    type: "improvement",
    title: "トップの新着コメントを5件表示にした",
    detail: "ホームの新着コメントは最新5件だけを出すようにしました。"
  },
  {
    date: "2026-09-19",
    type: "feature",
    title: "特定の日が空いている人を一覧表示できるようにした",
    detail: "Schedule で日付を選ぶかカレンダーの日付をクリックすると、その日の昼・夜それぞれで空いている人（○）と調整中（△）を一覧できます。不可・未入力も確認できます。"
  },
  {
    date: "2026-09-18",
    type: "feature",
    title: "部屋zipでシーンの背景を指定できるようにした",
    detail: "ココフォリア部屋zip作成で、各シーンの背景を「前景と同じ」「背景なし」「別画像」から選べるようにしました。追加した画像は前景になり、背景の初期値は前景と同じです。"
  },
  {
    date: "2026-09-08",
    type: "feature",
    title: "Tools の説明書を追加",
    detail: "Tools 一覧に各ツールの説明まとめを置き、詳しい説明書を追加しました。サイト全体の使い方ガイドにも Tools の章を足し、募集の先着／抽選の説明を揃えました。"
  },
  {
    date: "2026-09-08",
    type: "feature",
    title: "セッションボードを追加",
    detail: "Tools に、PDF・複数キャラの能力値／技能・メモを自由パネルで1画面に並べるセッションボードを追加しました。作業状態は JSON ファイルで書き出し・読み込みできます。"
  },
  {
    date: "2026-09-03",
    type: "improvement",
    title: "ヘッダーナビを主要7項目に整理",
    detail: "常時表示は Home / Characters / Sessions / Scenarios / Recruit / Schedule / なりチャ。Players・Impressions・Tools・使い方はホームの「その他」メニューへ移しました。"
  },
  {
    date: "2026-09-03",
    type: "feature",
    title: "感想ページを追加",
    detail: "感想の一覧・投稿・シナリオ／投稿者フィルタが使えるページを追加しました。感想投稿は他の作成と同様、管理者向け Discord 通知の対象になります。"
  },
  {
    date: "2026-08-30",
    type: "feature",
    title: "募集に期限・人数レンジ・先着/抽選を追加",
    detail: "募集人数の10人上限を撤廃し、下限〜上限表示・応募締切・先着/抽選を選べるようにしました。1ヶ月ごとの自動削除はやめ、期限切れは締め切りのみ行います。抽選募集は締切後に応募が上限を超えている場合、募集主が抽選できます。"
  },
  {
    date: "2026-08-30",
    type: "feature",
    title: "感想の閲覧をシナリオ通過者にも拡大",
    detail: "部内の卓参加・キャラ通過履歴に加え、部活外通過シナリオ（タイトルまたはシナリオID一致）があれば、同シナリオの感想を読めるようにしました。"
  },
  {
    date: "2026-08-30",
    type: "feature",
    title: "卓・シナリオの感想投稿を追加",
    detail: "卓詳細・シナリオ詳細に感想欄を追加しました。閲覧はシナリオ通過者（および自分が書いた投稿）に限定され、ネタバレは既定で隠します。シナリオ詳細では卓なし（部活外など）でも投稿できます。公開コメントとは別です。"
  },
  {
    date: "2026-08-09",
    type: "fix",
    title: "Discord通知のランダムキャラクターアイコンを修正",
    detail: "画像の参照先が旧GitHubパスのままだったため、セッション前日通知・募集満員通知でキャラ名・アイコンが差し替わらない不具合を修正しました。"
  },
  {
    date: "2026-08-09",
    type: "feature",
    title: "Tools をヘッダーに追加",
    detail: "画面上部ナビから便利ツール一覧へ移動できるようにしました。画像ボタン作成ツールは削除しました。"
  },
  {
    date: "2026-08-01",
    type: "improvement",
    title: "GM/PL向け便利ツールを試作中",
    detail: ""
  },
  {
    date: "2026-08-01",
    type: "fix",
    title: "存在しないページで再読み込みが続く不具合を修正",
    detail: "公開成果物に無いパスへアクセスしたとき、404 ページが誤った URL へ飛ばして読み込みを繰り返すことがありました。"
  },

  {
    date: "2026-08-01",
    type: "improvement",
    title: "隠しページを追加",
    detail: "ホーム画面で特定のキー操作をすると、特定のページに遷移できます。"
  },
  {
    date: "2026-07-29",
    type: "fix",
    title: "キャラ作成の外部データインポートを修正",
    detail: "細々としたバグを修正"
  },
  {
    date: "2026-07-29",
    type: "improvement",
    title: "監視機能の追加",
    detail: "キャラクター・シナリオ・卓・セッション・募集・なりきりチャットの新規作成成功時に、管理者（既定: p-001）へ Bot の DM で種別・名前・追加者を通知します。テスト用Webhook有効時は実DMせずプレビューのみ送ります。"
  },
  {
    date: "2026-07-23",
    type: "announcement",
    title: "スプラトゥーン レイダース発売",
    detail: "スプラトゥーン レイダースが発売されました。しばらくは夢中になってます。"
  },
  {
    date: "2026-07-24",
    type: "improvement",
    title: "内部リファクタで重複コードを削減",
    detail: "フロントの画像アップロード・部活外正規化・卓参加者解決・予定入力などを utils に集約し、player_detail のインラインスタイルを CSS へ移しました。Worker のレスポンス生成・Supabase通信・junction 書込みの重複も共通化しています。画面機能と外部APIの挙動は変更していません。"
  },
  {
    date: "2026-07-22",
    type: "feature",
    title: "使い方ガイドを整備",
    detail: "部員向けの使い方ガイド（docs.html）を目次・初回連携・FAQ付きで再構成し、ナビから開けるようにしました。Discord貼付用の Markdown（docs/使い方ガイド.md）も同内容で追加しています。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "ドキュメントを自己連携・配列列DROPに同期",
    detail: "api-contract・利用者向けdocs・プレイヤー／卓管理・DB_info・roadmap等を、GET/POST /api/me と runs 配列列DROP完了の実装状態に合わせて更新しました。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "プレイヤー名簿の読み込み固まりを修正",
    detail: "未連携バナーが「名簿を読み込み中…」のまま進まない問題を修正しました。連携UIをダッシュボード用API（scenarios/runs等）より先に独立実行し、名簿取得・Discord ID解決にタイムアウトを入れています。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "プレイヤー名候補の表示を修正",
    detail: "未連携時の名前選択が空になる問題を修正しました。名簿を認証なしで再取得し、候補件数の表示と名前ボタン一覧を追加しています。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "Discord ID一致時の自動連携と候補表示",
    detail: "名簿に同じDiscord IDがあるのに未連携扱いになる問題を修正し、一致した場合は自動連携します。選択ボックスはuser_id未設定の名簿をすべて表示するようにしました。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "Discord ID取得をOAuthトークン経由に補強",
    detail: "AuthメタデータにDiscord IDが無い場合でも、OAuthのprovider_tokenでDiscord APIからIDを取得できるようにしました。コピー・自己連携の両方が対象です。APIとフロントの再デプロイ後、一度再ログインしてください。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "プレイヤー自己連携の候補・Discord ID検出",
    detail: "未連携時に名前候補が出ない／Discord IDをコピーできない問題を修正しました。WorkerがAuth AdminとJWTからDiscord IDを補完し、連携候補名簿も /api/me から返すようにしました。"
  },
  {
    date: "2026-07-22",
    type: "feature",
    title: "プレイヤー自己連携",
    detail: "ホームの未連携案内から、自分のプレイヤー名を選んで Discord アカウントと名簿を紐付けできるようにしました。"
  },
  {
    date: "2026-07-22",
    type: "improvement",
    title: "プレイヤー連携判定を安定化",
    detail: "ホームの「プレイヤー連携が必要です」判定を Worker の /api/me（Discord自動連携込み）経由に切り替えました。名簿に Discord ID があるのにダッシュボードが出ないケースを改善します。"
  },
  {
    date: "2026-07-21",
    type: "feature",
    title: "キャラ作成で.txtインポート",
    detail: "キャラクター新規作成の外部データインポートで、従来のテキスト貼り付けに加え、.txtファイルのアップロードからも反映できるようにしました。"
  },
  {
    date: "2026-07-21",
    type: "feature",
    title: "Web操作まわりのUI改善",
    detail: "操作結果をtoast表示に統一し、スケジュールの副操作を折りたたみ、プレイヤー未連携時の案内バナー、プレイヤー名簿カード＋検索、詳細画面の「次にやること」導線を追加しました。ボタン／検索パネルの見た目も揃えました。"
  },
  {
    date: "2026-07-21",
    type: "fix",
    title: "卓参加者の表示とキャラ並びを修正",
    detail: "配列列削除後に卓の参加者・参加キャラが空になり、キャラ一覧の並びが崩れていた問題を修正しました（junctionをService Roleで読む）。スケジュールは「卓名 / セッション名」表示にしました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "キャラ並びとスケジュール表示を修正",
    detail: "キャラクター一覧の直近セッション順ソート（日時パース含む）を直し、スケジュールカレンダーの表示をセッション名ではなく卓タイトル優先に戻しました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓一覧のDB配列列依存を除去",
    detail: "卓一覧APIが runs の参加者配列列を読まなくなり、常に run_players / run_characters から組み立てるようにしました。画面の表示形式は従来どおりです。配列列のDROPはWorker再デプロイ後の手動SQLです。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "キャラ詳細の巨大ビューAPIを410で退役",
    detail: "GET /api/character_details は410 Goneになりました。詳細は characters / character_attributes / character_skill_list / character_scenarios の分割取得を使います。Flutterも同様に切り替え済みです。Worker・Flutter再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "壊れた画像URLをクリア",
    detail: "R2上に存在しない404画像URL（キャラ22件・シナリオ3件）をNULLにし、デフォルト画像へフォールバックするようにしました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "キャラ一覧の最終セッション取得を軽量化",
    detail: "キャラクター一覧の並び替え用に、毎回卓・セッション全件を取らず character_last_session ビューだけを使うようにしました（ビュー取得失敗時のみ従来の補完）。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓参加者の保存をjunctionのみに",
    detail: "卓の作成・更新で runs の参加者配列列へは書かず、run_players / run_characters だけを更新するようにしました。API応答の player_ids / characters は従来どおり junction から組み立てます。Worker再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓参加者の読取をjunctionのみに",
    detail: "卓一覧・フィルタ・権限・通知で配列列へのフォールバックをやめ、run_players / run_characters だけを参照するようにしました。APIの応答形（player_ids / characters）は従来どおりです。Worker再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "配列→junctionトリガー無効化手順を追加",
    detail: "Workerが卓参加者をjunction明示書込みする前提で、旧DBトリガーをDROPする手動SQLをdocsに追加しました。適用はSupabase Dashboardから行ってください。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓メンバー判定をjunction優先に",
    detail: "セッション通知・卓の編集権限・予定一日占有で、参加者判定を run_players 優先（配列はフォールバック）に切り替えました。Worker再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓の参加者保存をjunction明示書込みへ",
    detail: "卓の作成・更新時に run_players / run_characters をWorkerが直接洗い替えるようにしました（配列列は互換のため同時更新）。APIレスポンス形式は従来どおりです。Worker再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "旧シナリオ・セッション一覧APIを410で退役",
    detail: "GET /api/scenario_list と /api/session_list は410 Goneになりました。一覧は scenario_summary / sessions を使ってください。DBビューのDROPは任意の手動SQLです。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "シナリオ・セッション一覧を軽量APIへ一本化",
    detail: "Webのシナリオ一覧を scenario_summary、セッション／スケジュールを sessions のみ参照するよう変更しました（旧 scenario_list / session_list はフォールバック廃止）。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: 詳細画面の画像が見切れないよう調整",
    detail: "シナリオ・キャラ・卓・募集などの詳細で、カバー画像を画面内に収めて全体が見えるように表示するよう修正しました。"
  },
  {
    date: "2026-07-21",
    type: "feature",
    title: "スマホ版: 大量更新",
    detail: "スマホ版にいろんな機能を追加（web版の再現）"
  },  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: 予定カレンダーと一括入力",
    detail: "スマホ版ホーム（ログイン＋プレイヤー連携時）に予定カレンダーを追加し、昼/夜の空きを一括入力・保存できるようにしました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: ホームに個人ダッシュボード",
    detail: "Discordログインかつプレイヤー連携があると、スマホ版ホームに自分の次回予定・自分の募集・プレイスタイルおすすめを表示します。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: ログイン後に古い画面へ飛ばないよう修正",
    detail: "Discordログインの戻り先を、公開URL固定ではなくいま開いている画面のオリジンに合わせるようにしました（ローカル検証時など）。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: コメント展開・気になる・募集応募",
    detail: "スマホ版でシナリオ以外の詳細にもコメント投稿できるようにし、気になるトグルと募集の応募／取消にも対応しました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版: Discordログインとシナリオコメント投稿",
    detail: "スマホ版でDiscord（Supabase Auth）ログインができるようになり、シナリオ詳細からコメントを投稿できるようになりました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "おすすめシナリオから経験済みを除外",
    detail: "ホームのプレイスタイルおすすめから、PL通過済・GM経験済・部活外として登録したシナリオを除くようにしました。"
  },
  {
    date: "2026-07-21",
    type: "feature",
    title: "ホームにおすすめシナリオを表示",
    detail: "ログイン後のダッシュボードに、自分のプレイスタイル傾向と合うシナリオ（最大5件）を表示するようにしました。募集中のものは「募集中」リンクも出ます。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "卓一覧APIの参加者をjunction優先で組み立て",
    detail: "GET /api/runs が run_players / run_characters から参加者と参加キャラを組み立てるようになりました（レスポンス形式は従来互換）。Worker再デプロイ後に有効です。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "画像差し替え時に旧R2ファイルを削除",
    detail: "キャラ・シナリオ編集で新しい画像をアップロードしたとき、差し替え前のR2オブジェクトを自動削除するようにしました（デフォルト画像は対象外）。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "画像URLの404監査を実施",
    detail: "キャラ・シナリオの公開画像URLを一括確認し、R2上で404の25件を洗い出しました。壊れたURLのNULL化用SQLを docs に用意しています。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "プレイスタイル用語の統一と改善ドキュメント整備",
    detail: "シナリオ傾向の「活躍推奨」を「主体推奨」に揃え、用語表・画像監査手順・データ掃除SQL・Web/Flutterパリティ表などを docs に追加しました。ホームのプレイヤー未連携時の案内も分かりやすくしました。"
  },
  {
    date: "2026-07-21",
    type: "improvement",
    title: "スマホ版にスケジュール照合を追加",
    detail: "ホーム画面から複数プレイヤーの空き予定を月単位で照合できるようにしました（ゲスト閲覧・書込みなし）。"
  },
  {
    date: "2026-07-19",
    type: "feature",
    title: "プレイスタイル用語を没入欲・主体欲に変更",
    detail: "プレイヤーのプレイスタイル傾向で、化身欲を没入欲、活躍欲を主体欲に名称変更しました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版プレイヤー一覧をアイコン＋レーダー表示に変更",
    detail: "プレイヤー一覧を名前・アイコン（icon_url のキャラ画像）・プレイスタイルのレーダーチャート表示にし、IDは出さないようにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版セッション一覧を進行中／終了済タブに変更",
    detail: "セッション一覧の上部タブを「進行中」「終了済」にし、完了（done）の卓は終了済、それ以外は進行中に表示するようにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版下部タブの並びをWebヘッダに合わせた",
    detail: "下部ナビゲーションを「ホーム・キャラ・セッション・シナリオ・募集・PL」の順にし、特設サイトのヘッダと同じ並びにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版 Webのfaviconを特設サイトと統一",
    detail: "スマホ版のファビコンを、特設サイトと同じ画像に揃えました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版卓カバーをシナリオ画像へフォールバック",
    detail: "卓（セッション）に専用画像がないとき、紐づくシナリオのカバーを表示し、それもなければデフォルト画像を使うようにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版一覧をカードグリッド表示に変更",
    detail: "プレイヤー・シナリオ・セッション・募集・キャラクターの一覧を、画面幅に応じて1行に複数並ぶタイル表示にしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "部活外シナリオをログインなしで登録可能にした",
    detail: "プレイヤー詳細の「部活外を追加」を、Discordログインなしで利用できるようにしました。どのプレイヤーの部活外履歴も追加・削除できます。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "Flutter Webで一部のR2画像が表示されない問題を修正",
    detail: "CanvasKitの画像バイト取得に失敗するケース向けに、特設サイトのimgタグと同様のHTML要素表示へフォールバックするようにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "Flutterで欠落したR2画像をデフォルト画像にフォールバック",
    detail: "DB上のimage_urlが404のとき、特設サイトと同様にR2のデフォルト画像へ切り替えるようにしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "Flutter WebからR2画像が読めないCORSエラーを解消",
    detail: "公開アセット用R2バケットにGET/HEAD向けCORSを設定し、fctzs-flutter など別オリジンからの画像表示を可能にしました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版閲覧アプリの見た目を特設サイトに寄せた",
    detail: "配色・カード・ステータスバッジ・見出し下線など、css/style.css のトーンに合わせて一覧と詳細のUIを調整しました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "Flutter Webを別Workerで限定公開できる経路を追加",
    detail: "Worker fctzs-flutter（https://fctzs-flutter.daruji.workers.dev/）向けのビルド・デプロイと GitHub Actions を用意しました。手順は docs/flutter-web-deploy.md です。"
  },
  {
    date: "2026-07-19",
    type: "feature",
    title: "全員の部活外通過シナリオを一覧で確認できるようにした",
    detail: "シナリオ一覧の「部活外シナリオ」ボタンから、各メンバーが登録した部活外の通過シナリオをまとめて確認できます。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版並列クライアントで特設サイトをゲスト閲覧できるようにした",
    detail: "ホーム・プレイヤー・シナリオ・セッション・募集・キャラクターの一覧/詳細と相互遷移を実装しました（書込み・ログインは未対応）。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "スマホ版並列クライアントの最初のマイルストーンを開始",
    detail: "flutter/fctzs_app を作成し、API Base表示・Players/Scenarios一覧・プルリフレッシュ（ゲストGET）まで実装しました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "プラットフォーム方針ドキュメントを現行構成に整合",
    detail: "ロードマップのPhase進捗とWorkers静的配信の表記を揃え、移行締めのコード完了と運用チェックを分離しました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "リポジトリ内の不要ファイルを整理",
    detail: "空ファイル・実験用Worker雛形・陳腐化した仕様ドラフト・未使用スクリプトを削除し、readmeの構成説明を現行運用に合わせました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "システム説明書とDBドキュメントを現行スキーマに更新",
    detail: "docs.htmlとdocs配下を、気になる・GM可能・部活外通過・ホーム再配置・セッション検索・代理作成を含む現行仕様とinformation_schema準拠の列一覧に合わせました。"
  },
  {
    date: "2026-07-19",
    type: "improvement",
    title: "プレイヤー詳細の部活外・GM可能登録をモーダル化",
    detail: "PL通過済の「部活外を追加」とGM可能の「登録」を見出し横ボタン＋モーダル操作に変更し、一覧を見やすくしました。"
  },
  {
    date: "2026-07-19",
    type: "feature",
    title: "部活外シナリオを個人の通過済として登録できるようにした",
    detail: "プレイヤー詳細のPL通過済に、サイト未登録のシナリオを個人履歴として追加・削除できます。シナリオ一覧には出ません。"
  },

  {
    date: "2026-07-19",
    type: "fix",
    title: "キャラクター作成時の所有者上書きを修正",
    detail: "代理作成でプレイヤー欄を別メンバーにしても作成者へ上書きされていました。フォームで選んだ所有者を保存し、編集権限は作成者の Auth に紐づけます。"
  },

  {
    date: "2026-07-19",
    type: "feature",
    title: "シナリオの「気になる」とGM可能登録を追加",
    detail: "シナリオ詳細で気になるをトグルでき、初回ON時のみGM可能登録者へDiscord DMで通知します。プレイヤー詳細とシナリオ詳細からGM可能シナリオを登録できます。"
  },

  {
    date: "2026-07-18",
    type: "feature",
    title: "Homeダッシュボードのレイアウトを再配置",
    detail: "ログイン後は左に自分の次回予定・募集、右に予定カレンダー、下段に部全体の直近予定と進行中セッションを表示するようにしました。"
  },

  {
    date: "2026-07-18",
    type: "feature",
    title: "セッション一覧に検索・絞り込みを追加",
    detail: "キーワード（タイトル・シナリオ・GM・PL）、ステータス、システムで卓一覧をリアルタイムに絞り込めるようにしました。"
  },

  {
    date: "2026-07-18",
    type: "improvement",
    title: "卓情報更新の Forbidden を緩和",
    detail: "Service Role 経由の卓更新で Auth所有者のみ許可していたため、GM・参加プレイヤーや user_id 未設定の旧卓が更新できませんでした。メンバー編集を許可し、未所有卓は更新時に所有者を紐付けます。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "調整さんCSVインポートの Upsert 重複エラーを修正",
    detail: "複数プレイヤー分の予定をログイン中本人のIDへ上書きしていたため複合キーが衝突していました。本人のみ／複数人取込を分岐し、同一キーは後勝ちで畳むよう修正しました。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "卓作成時の run_players RLS エラーを解消",
    detail: "junction同期トリガーが利用者JWTのRLSに掛かっていたため、所有者の Auth UUID を明示したうえで Service Role 経由で卓を作成・更新するよう変更しました。"
  },
  {
    date: "2026-07-17",
    type: "fix",
    title: "ログイン本人のプレイヤー解決を Auth UUID / Discord ID で分離",
    detail: "Auth UUID と Discord snowflake を混同しないよう、players.user_id と players.discord_id を別経路で解決し、未連携時は discord_id から user_id を自動紐付けします。募集応募はログイン中の自分のみになりました。"
  },
  {
    date: "2026-07-17",
    type: "fix",
    title: "ココフォリア出力をシステム別の参照形式へ寄せた",
    detail: "能力値キー解決、公式の技能→能力マップ（複数対応時は最大判定値）、CoC7のCC記法・MOV・幸運、システム別の参照形式へ寄せました。"
  },
  {
    date: "2026-07-17",
    type: "fix",
    title: "新規作成後の遷移先を詳細画面へ統一",
    detail: "卓・シナリオの新規作成後にトップや一覧へ戻っていた遷移を、作成したレコードの詳細画面へ変更しました。キャラクター・募集は従来どおり詳細へ遷移します。"
  },
  {
    date: "2026-07-17",
    type: "fix",
    title: "セッション通知に観戦希望者メンションを反映",
    detail: "定期Discord通知が sessions.notes の観戦希望（<@ID>）を読んでいなかったため、Cron通知のメンションと埋め込み【観戦】へ含めるよう修正しました。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "Cloudflare Pages移行とFlutter並列の土台を整備",
    detail: "公開URLをsite-configへ集約し、Pages用dist生成とデプロイworkflowを追加しました。Worker API契約とFlutter学習用スケルトンもdocs/flutterへ用意しています。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "書込み認証と所有権の防御を強化",
    detail: "全書込みのJWT実検証、募集・応募・予定の所有者サーバー解決、予定一日占有のWorker化、R2アップロード制限、nightreign API削除を行いました。DiscordはテストWebhook切替に対応しています。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "認証・データ所有権の境界を強化",
    detail: "画像アップロードのJWT検証、卓参加者だけの通過履歴同期、関連データの所有者RLS、予定比較の通信競合、募集削除時の応募CASCADEを修正しました。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "DB/API軽量化へ段階移行",
    detail: "一覧・詳細・予定比較を必要範囲だけ取得する新APIへ切り替え、junction/ビュー/RLSの手動適用手順と、ビュー未適用時の旧APIフォールバックを整備しました。"
  },
  {
    date: "2026-07-17",
    type: "improvement",
    title: "プロジェクト内部を保守しやすく整理",
    detail: "画面間の共通処理を集約し、各画面とAPIの処理を責務ごとに整理しました。表示・操作・API仕様は維持したまま、回帰チェックと意図コメントも整備しています。"
  },
  {
    date: "2026-07-17",
    type: "feature",
    title: "ホーム画面をマイダッシュボード化",
    detail: "ログイン中は自分の次回セッション、募集状況、予定未入力日が分かるミニカレンダーを表示し、ホームから予定を入力できるようにしました。各画面のカレンダー描画も共通化しています。"
  },
  {
    date: "2026-07-17",
    type: "feature",
    title: "パッチノート専用ページを公開",
    detail: "Gitのコミット差分から過去の更新内容を日付別に整理し、トップの最新5件と全履歴を共通データから確認できるようにしました。"
  },
  {
    date: "2026-07-17",
    type: "feature",
    title: "募集カードに傾向マッチング機能を追加",
    detail: "新着順を維持したまま、ログイン中プレイヤーの欲求と募集シナリオの傾向から相性を判定してマッチ度を表示します。"
  },
  {
    date: "2026-07-16",
    type: "fix",
    title: "予定比較結果のカレンダー表示を修正",
    detail: "予定比較とシナリオ一覧で重複していたバッジのスタイルを分離し、比較結果の○・△・×が各日付に表示されるようにしました。"
  },
  {
    date: "2026-07-16",
    type: "feature",
    title: "シナリオ一覧に高度な検索とマッチ度表示を追加",
    detail: "人数、時間、ロスト率、プレイスタイル傾向による検索と、自身の欲求パラメータに基づく相性表示に対応しました。"
  },
  {
    date: "2026-07-16",
    type: "feature",
    title: "シナリオ情報を構造化",
    detail: "プレイ人数、プレイ時間、ロスト率を登録・編集できるようにし、一覧画面の絞り込み条件として利用できるようにしました。"
  },
  {
    date: "2026-07-15",
    type: "feature",
    title: "プレイスタイル傾向タグを追加",
    detail: "シナリオごとに3軸のプレイスタイル傾向を登録し、シナリオ一覧・詳細画面・募集カードで確認できるようにしました。"
  },
  {
    date: "2026-07-14",
    type: "improvement",
    title: "モーダル操作とスマートフォン表示を改善",
    detail: "各画面のモーダルをネイティブなdialog要素へ統一し、背景スクロールのロック、ESCキーでの終了、スマートフォン向け表示に対応しました。"
  },
  {
    date: "2026-07-14",
    type: "improvement",
    title: "各詳細画面のUIを調整",
    detail: "キャラクター、シナリオ、セッション、募集、予定比較の情報配置と操作性を見直しました。"
  },
  {
    date: "2026-07-13",
    type: "improvement",
    title: "画像アップロード時の自動圧縮に対応",
    detail: "キャラクター、シナリオ、卓の画像を送信前にブラウザ側でリサイズし、WebP形式へ圧縮するようにしました。"
  },
  {
    date: "2026-07-12",
    type: "feature",
    title: "セッション観戦希望機能を追加",
    detail: "セッション詳細画面から観戦希望を登録し、対象メンバーをDiscordの定期通知へ含められるようにしました。"
  },
  {
    date: "2026-07-12",
    type: "feature",
    title: "詳細画面のコメント機能を拡充",
    detail: "キャラクター、シナリオ、セッション、募集、プレイヤーの各詳細画面でコメントを投稿・表示できるようにしました。"
  },
  {
    date: "2026-07-12",
    type: "improvement",
    title: "システム使用手順書を更新",
    detail: "画像アップロード、プレイヤー詳細、コメントなどの新機能をdocs.htmlへ反映しました。"
  },
  {
    date: "2026-07-12",
    type: "fix",
    title: "セッション詳細画面の表示エラーを修正",
    detail: "JavaScriptの重複宣言による構文エラーを解消し、セッション詳細を正常に表示できるようにしました。"
  },
  {
    date: "2026-07-11",
    type: "release",
    title: "FCTZS TRPG部 特設サイト開発チームにエージェントAIが参加",
    detail: "AIが開発チームに参加し、面倒なものも簡単に作れるようになりました。"
  },
  {
    date: "2026-07-11",
    type: "feature",
    title: "Cloudflare R2画像アップロードに対応",
    detail: "キャラクター、シナリオ、卓のカバー画像をWeb画面から直接アップロードし、各詳細画面へ反映できるようにしました。"
  }
]);
