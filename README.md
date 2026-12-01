# LINGUA — 語学リーダー

EPUB / PDF リーダー（長押しで辞書、単語帳の書き出し、本棚、オフライン辞書）。サーバー不要の静的サイトです。

## GitHub Pages で公開する
1. このフォルダの中身をすべてリポジトリのルートに置く（index.html と同じ階層に辞書ファイルが必要）
2. Settings → Pages → Branch を `main` / `/ (root)` にして保存
3. 表示された URL を iPhone の Safari で開き、共有ボタン → 「ホーム画面に追加」

## 注意
- 本・設定・単語帳はブラウザ内（IndexedDB / localStorage）に保存されます。端末ごと・URLごとに別管理です。定期的に本棚のバックアップ機能で書き出してください。
- 辞書データ：EJDict（CC0）／JMdict（EDRDG, CC BY-SA）・FreeDict（GPL/CC BY-SA）／simplemma・german-nouns（Wiktionary由来, CC BY-SA）。pdf.js（Apache-2.0）。
