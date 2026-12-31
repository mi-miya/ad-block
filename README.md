# 広告ブロック

広告の通信を止め、残った広告枠を隠す Chrome 拡張機能です。閲覧の記録は外部に送りません。

## 入れ方

`rules/` は Git に入れていません。`rules/` がないときは、先に「フィルターの更新」の `node tools/build.mjs` を実行してください（Node.js が必要）。

1. Chrome で `chrome://extensions` を開く
2. 右上の「デベロッパー モード」をオンにする
3. 「パッケージ化されていない拡張機能を読み込む」で、この `ad-block` フォルダを選ぶ

「デベロッパー モード」はオンのままにしてください。オフにすると、フィルターの更新後に Chrome がこの拡張機能を止めます。

すでに開いているページでは、再読み込みすると広告が止まります。

## 使い方

ツールバーのボタンから、今のサイトだけ、またはすべてのサイトで止められます。切り替えると、開いているページを再読み込みします。ボタンの数字はそのページで止めた通信の数です。

表示が崩れるサイトや、広告ブロックを止めるよう求めるサイトでは、そのサイトだけオフにしてください。

## フィルターの更新

Windows のタスク スケジューラ「AdBlock Filter Update」が、毎月1日の12時にフィルターを作り直します。PC が動いていなかったときは、次に使えるときに実行します。拡張機能は1時間ごとに確かめ、新しくなっていれば自分で読み込み直します。

別の PC に移したときやフォルダを動かしたときは、次のコマンドでタスクを登録します（Node.js が必要）。

```powershell
powershell -ExecutionPolicy Bypass -File tools/register-task.ps1
```

すぐに更新したいときは、次のコマンドを実行します。

```powershell
node tools/build.mjs
```

自動更新をやめるときは、次のコマンドでタスクを消します。

```powershell
Unregister-ScheduledTask -TaskName "AdBlock Filter Update"
```

ポップアップに「自動更新が止まっているようです」と出たら、45日以上更新されていません。

## できないこと

- YouTube などの動画広告を飛ばす
- 広告のポップアップウィンドウを止める
- 広告ブロックの検出を避ける
- 埋め込み枠（iframe）の中の広告枠を隠す（通信は止める）

## しくみ

| ファイル | 役割 |
| --- | --- |
| `tools/build.mjs` | フィルターリストを取得して `rules/` に変換する |
| `rules/network.json` | 止める通信のルール（declarativeNetRequest） |
| `rules/generic.css` | どのサイトでも隠す広告枠 |
| `rules/cosmetic.json` | サイトごとに隠す広告枠と例外 |
| `background.js` | 設定をルールと CSS に反映する |
| `popup.html` | オン・オフの画面 |

## フィルターリストとライセンス

- [EasyList](https://easylist.to/)（[ライセンス](https://easylist.to/pages/licence.html)）
- [AdGuard Japanese filter](https://github.com/AdguardTeam/AdguardFilters)（[ライセンス](https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE)）

`rules/` はこの2つを変換したものです。人に配ったり Chrome ウェブストアに出したりするときは、両方のライセンスの条件を確認してください。
