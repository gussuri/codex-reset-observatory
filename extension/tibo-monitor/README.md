# 📡 Tibo Real-Time Monitor (Chrome Extension - Manifest V3)

Tampermonkeyに依存しない自分専用のChrome Manifest V3拡張機能です。  
X (旧Twitter) 上で Tibo 氏（`@thsottiaux`）の投稿をリアルタイムで検知し、Codex Reset Observatory の Webhook API へ安全に送信します。

---

## ⚠️ 重要：X（旧Twitter）の翻訳設定について

* 本システムの分類エンジン（`lib/radar/classification.ts`）は**英語テキスト前提**で高精度な判定を行います。
* Xのブラウザ自動翻訳が有効化され、日本語訳が表示されている投稿は誤判定を防ぐため**自動的に送信がスキップ**され、監査ログ `last_scan_error` に `translated_text_detected` が記録されます。
* 夜間監視を行うブラウザタブでは、必ず **「原文を表示（View original text）」** の状態にして監視を行ってください。

---

## 🔒 セキュリティアーキテクチャ

* **完全分離構成**: DOMを解析する `content.js` は秘密鍵を持ちません。
* **背景通信**: 投稿を検知すると `chrome.runtime.sendMessage` で `service-worker.js` へ投稿情報のみを渡します。
* **trusted context限定**: `service-worker.js` が `chrome.storage.local` から `TIBO_WEBHOOK_SECRET` を読み出し、拡張機能自身のtrusted contextからのみアクセスできるよう制限したうえでWebhook APIへ送信します。ソースコードやGitリポジトリに秘密鍵が含まれることはありません。

---

## 🛠 1. インストール手順

1. Chrome ブラウザを開き、アドレスバーに `chrome://extensions` と入力してアクセスします。
2. 画面右上にある **「デベロッパー モード」** のトグルスイッチを **ON** にします。
3. 画面左上に表示される **「パッケージ化されていない拡張機能を読み込む」** ボタンをクリックします。
4. ファイル選択ダイアログで、本リポジトリの `extension/tibo-monitor/` フォルダを選択して読み込みます。

---

## ⚙️ 2. 初期設定手順

1. `chrome://extensions` 画面で **「Codex Reset Observatory - Tibo Real-Time Monitor」** の **「詳細」** をクリックします。
2. 画面下の **「拡張機能のオプション」** をクリックします（または拡張機能アイコンの右クリックメニューから「オプション」を選択）。
3. **`TIBO_WEBHOOK_SECRET`**: Vercel の環境変数で設定した秘密鍵を入力します。
4. **`Observatory Domain`**: `https://codex.gussuriworks.com` (デフォルト)
5. **「保存」** ボタンをクリックします。
6. **「接続テスト」** ボタンをクリックし、`✅ 接続テスト成功！` と表示されることを確認してください。

---

## 🧪 3. 動作確認方法

1. X（旧Twitter）で `@thsottiaux` のプロフィールページ（`https://x.com/thsottiaux`）と、返信ページ（`https://x.com/thsottiaux/with_replies`）を開きます。通常投稿だけを監視する場合はプロフィールだけでも動作します。通知ページ（`https://x.com/notifications`）も補助的なスキャン対象です。
2. F12 キーを押して Chrome デベロッパー ツール（コンソール）を開きます。
3. `[Tibo Extension] Content script initialized with Translation Guard & Strict Storage-First InFlight Removal.` というログが表示されていることを確認します。
4. 5分ごとに `[Tibo Extension] Heartbeat sent successfully by leader tab.` が出力され、新しい投稿が検知されると自動的に Webhook 送信が行われます。

### Xの新旧レイアウト（v1.0.9）

- 旧レイアウトの解析は維持します。新レイアウトでは投稿者欄の本人のリンク、本文、引用カードを別々に読み取ります。絶対時刻がない場合は、公開投稿IDに含まれる時刻を使い、丸められた相対時刻からは推測しません。
- 返信一覧では、同じ表示行の親・子2枚と両方の投稿URLが一致する組、または明示の返信マーカーを確認します。返信関係を確認できない投稿は、通常投稿として誤送信しません。通常投稿はプロフィール側で取得し、返信先が明示された返信は返信一覧から取得します。
- 更新は監視プロファイルの `chrome://extensions` で既存の拡張を再読み込みし、プロフィール・返信タブを再読み込みします。拡張を削除しないため設定はそのままです。
- ブラウザー回帰テスト: `pnpm exec playwright install chromium` の後に `pnpm exec tsx --test tests/integration/tiboMonitorNewX.test.ts`。

## 💬 4. 返信タブの運用

- Service Workerは約10分ごとにプロフィールと返信のタブを最大1つずつ再読み込みします。拡張機能がタブを自動で作成・閉じることはありません。
- Chromeのプロファイル起動時にも、すでに開いているプロフィールと返信の監視タブを最大1つずつ再読み込みします。これは既存ページのDOMスキャンを早く始めるための動作で、タブの自動作成や過去投稿のbackfillではありません。DOMに読み込まれていない投稿の取得は保証しません。
- 片方のタブを閉じても、もう片方の監視は継続します。返信タブがない、またはスキャンが停滞している場合は、オプション画面のローカル診断ログで `sourceTimeline=with_replies` と `monitored_tab_missing` / `timeline_stalled` を確認します。
- 返信先ハンドルや親文脈は、Xが同じ投稿記事内に明示した情報、または返信タブで子側incoming connectorと直前の親cell側outgoing connectorが両方確認できる場合だけ保存します。返信関係とTibo自身の投稿情報が確認できれば、第三者の親文脈が未取得でも返信本文を送ります。第三者の親投稿は自動展開しません。
- 返信タブでは、画面の大半を占める第三者親投稿がconnectorで確認され、Tibo返信が見つからない場合に限って最大4回・10秒以内のscroll recoveryを行います。ユーザー操作やページ移動で停止し、再試行には60秒以上空けます。追加タブやX APIは使いません。
- 返信は収集・保存・分類しますが、返信であることだけでリセット予告・実施シグナルを強めず、正式履歴や公開確率へ自動反映しません。

### v1.0.10: 構造に基づく投稿検出

監視ページの main 要素や article の role に変更があっても、投稿ヘッダー・本人ハンドル・永続リンク・本文の構造から検出します。引用内の入れ子投稿は独立した投稿として送信しません。新しい診断マーカーは `v1.17-structural-post-discovery` です。ページがログイン要求や空画面のままの場合は取得できないため、30分間解析成功がない場合はサーバーの監視ヘルスが異常として通知します。

### v1.0.12
Reload the unpacked extension in chrome://extensions, then reload the existing profile and replies tabs. Selector v1.19-background-body-discovery accepts a unique owned language body inside a header-adjacent wrapper, including layout-suppressed background tabs while rejecting explicitly hidden content. Heartbeats include bounded body discovery counts for Tibo articles only, never DOM or text.

### v1.0.13
Distinguishes body-local hiding from hiding shared with the verified post header, reporting bounded reason codes for attributes, CSS display, visibility and content-visibility. These diagnostics do not change which posts are eligible. Reload the existing unpacked extension and monitored tabs after updating.

### v1.0.14
The December 30 live capture showed a pending React server-rendered timeline (`div#S:0[hidden]`) with the matching `template#B:0` in the otherwise empty main timeline. Background tabs had received all post bodies but the replacement script had not run. The parser now accepts only a uniquely paired stream on the monitored profile/replies route, with a matching navigation permalink and uniquely owned body; generic hidden posts, duplicates, unrelated timelines, quotes, and body-local hiding remain excluded. This path does not execute the replacement script or alter the page. `background_streamed` in the heartbeat distinguishes these cases. Reload the extension and the two monitored tabs.
