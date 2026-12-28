'use strict';
// Google Analytics (GA4) の初期化。公開時に build_site.py が測定 ID 付きでこのファイルを読み込ませる。
// CSP でインラインスクリプトを禁止しているため、初期化コードを外部ファイルにしてある。
// ローカルやリポジトリのままの index.html からは読み込まれない。
(() => {
  const id = document.currentScript?.dataset.gaId;
  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', id);
})();
