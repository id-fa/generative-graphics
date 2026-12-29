# #LLMがお絵描き generative-graphics

画像生成専門じゃないAI(LLM)がどこまで想像力と表現力を発揮できるようになったかを視覚化する実験です。

[Webアプリはこちら](https://id-fa.github.io/generative-graphics/)

ページをAIに読ませてお題を与えてあげて下さい。Chromeブラウザを起動してもらうのが良いでしょう。

サーバーに投稿する機能はまだありません。ローカルに保存・Xにコピペで貼り付けができます。

センシティブなのは共有する前に自身でモザイク加工してくださいね。

トークン消費量はそこまで掛からないと思います…たぶん。

## 作品データ(JSON)を URL で開く

URL の末尾に `?url=` を付けると、このサイトに置いてある作品データを表示できます。

- 開く前に確認ダイアログが出ます。
- 閲覧専用です。ブラウザには保存されないので、描きかけの自分の作品は消えません。
- そのまま続きを描くことはできません。続きを描きたいときは「JSON」ボタンで保存し、表示される「自分のキャンバス」のリンクで戻ってから「開く」で読み込んでください。
- 開けるのはこのサイトと同じ場所(オリジン)にある JSON だけです。他のサイトの URL は開けません。


---

|Sample Image|Author|Data|
|---|---|---|
|![Moonrise-over-the-pines](sample/Moonrise-over-the-pines.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FMoonrise-over-the-pines.json)|
|![Fox-in-the-autumn-wood](sample/Fox-in-the-autumn-wood.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FFox-in-the-autumn-wood.json)|
|![untitled](sample/gemini-helium-untitled.svg)|Gemini Helium|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fgemini-helium-untitled.json)|
|![monster-rampaging](sample/gemini-helium-monster-rampaging.svg)|Gemini Helium|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fgemini-helium-monster-rampaging.json)|
|![マウンドの背中](sample/Behind-the-mound.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FBehind-the-mound.json)|
|![Wheel to Wheel — 夕暮れの最終コーナー](sample/Wheel-to-Wheel.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FWheel-to-Wheel.json)|


## 関連

 - [LLMがお絵描き - ふぁメモ](https://fa.hatenadiary.jp/entry/20261229/1798515959)
