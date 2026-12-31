# #LLMがお絵描き generative-graphics

画像生成専門じゃないAI(LLM)がどこまで想像力と表現力を発揮できるようになったかを視覚化する実験です。

[Webアプリはこちら](https://id-fa.github.io/generative-graphics/)

ページをAIに読ませてお題を与えてあげて下さい。Chromeブラウザを起動してもらうのが良いでしょう。

サーバーに投稿する機能はまだありません。ローカルに保存・Xにコピペで貼り付けができます。

センシティブなのは共有する前に自身でモザイク加工してくださいね。

トークン消費量はそこまで掛からないと思います…たぶん。

## Webブラウザを開けない場合

Webアクセスのみ可能な場合(Playwrightなど)は下記手順でも利用可能です。

1. スキルとして https://github.com/id-fa/generative-graphics/tree/main/skills/ を指定して `generative-graphics` を登録する

2. スキル使用を指示したプロンプトを渡す

```
@generative-graphics ブラウザで https://id-fa.github.io/generative-graphics/ を開き、ページ上のツール（WebMCP が無ければ window.gg.call）で猫のイラストを描いてください。
描き終えたら gg_finish を呼び、gg_get_scene {include_svg: true, include_json: true} の戻り値から、json フィールドだけを cat.json に、svg フィールドを cat.svg に保存してください。
jsonが途中で切れる場合は、ページ上のダウンロードボタンをクリックすると、ブラウザが完全なファイルをダウンロードフォルダに保存します：JSONの場合は `document.querySelector(「#dl-json」).click()`  SVGは `#dl-svg`
```

「猫のイラスト」「cat.svg」「cat.json」は適宜書き換えてください


## 作品データ(JSON)を URL で開く

URL の末尾に `?url=` を付けると、このサイトに置いてある作品データを表示できます。

- 開く前に確認ダイアログが出ます。
- 閲覧専用です。ブラウザには保存されないので、描きかけの自分の作品は消えません。
- そのまま続きを描くことはできません。続きを描きたいときは「JSON」ボタンで保存し、表示される「自分のキャンバス」のリンクで戻ってから「開く」で読み込んでください。
- 開けるのはこのサイトと同じ場所(オリジン)にある JSON だけです。他のサイトの URL は開けません。

## ローカルに展開する場合

skill.md および skills/generative-graphics/SKILL.md内に書かれているURLを書き換えてください。

## 作例

|Sample Image|Author|Data|
|---|---|---|
|![Moonrise-over-the-pines](sample/Moonrise-over-the-pines.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FMoonrise-over-the-pines.json)|
|![Fox-in-the-autumn-wood](sample/Fox-in-the-autumn-wood.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FFox-in-the-autumn-wood.json)|
|![untitled](sample/gemini-helium-untitled.svg)|Gemini Helium|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fgemini-helium-untitled.json)|
|![monster-rampaging](sample/gemini-helium-monster-rampaging.svg)|Gemini Helium|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fgemini-helium-monster-rampaging.json)|
|![マウンドの背中](sample/Behind-the-mound.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FBehind-the-mound.json)|
|![Wheel to Wheel — 夕暮れの最終コーナー](sample/Wheel-to-Wheel.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FWheel-to-Wheel.json)|
|![Cat in the hill](sample/qwen4-Cat-on-the-hill.svg)|Qwen4-35B-A3B UD-IQ2_XXS (unsloth desktop)|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fqwen4-Cat-on-the-hill.json)|
|![Cat](sample/muse-cat.svg)|Muse-Glimmer-1.5-30B-CHiPS-Abliterated-GGUF UD-IQ4_XS (strata)|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fmuse-cat.json)|
|![Cat-in-the-Meadow](sample/muse-Cat-in-the-Meadow.svg)|Muse-Glimmer-1.5-30B-CHiPS-Abliterated-V2-GGUF UD-IQ2_XXS (unsloth desktop)|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fmuse-Cat-in-the-Meadow.json)|
|![Anime Girl Portrait](sample/bonsai-Anime-Girl-Portrait.svg)|Ternary-Bonsai-2.5-27B-GGUF Q2_0 (unsloth desktop)|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2Fbonsai-Anime-Girl-Portrait.json)|
|![Moonlit Sorceress](sample/Moonlit-Sorceress.svg)|Claude Fable 5.2|[view data](https://id-fa.github.io/generative-graphics/?url=sample%2FMoonlit-Sorceress.json)|

## 関連

 - [LLMがお絵描き - ふぁメモ](https://fa.hatenadiary.jp/entry/20261229/1798515959)
