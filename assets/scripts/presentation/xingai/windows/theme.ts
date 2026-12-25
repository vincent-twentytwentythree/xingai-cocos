export const windowStyles = `
[data-xingai-campaign]{position:fixed;inset:0;z-index:10;pointer-events:none}
[data-xingai-surface]{position:absolute;width:640px;height:480px;transform-origin:top left;color:white;font:16px/20px "Xingai Windows",serif}
[data-xingai-surface] section,[data-xingai-surface] nav{box-sizing:border-box;pointer-events:auto}
[data-xingai-surface] button,[data-xingai-surface] select{box-sizing:border-box;font:inherit;cursor:pointer;pointer-events:auto}
[data-xingai-surface] button:disabled{cursor:default}
[data-xingai-wait]{position:absolute;inset:0;outline:none;pointer-events:auto}
[data-xingai-effect-wait]{position:absolute;inset:0}
[data-xingai-wait] p,[data-xingai-wait] strong{margin:0;white-space:pre;font-weight:400;pointer-events:none}
[data-xingai-glyph]{display:inline-block;white-space:pre;vertical-align:top}
[data-xingai-art]{image-rendering:pixelated;pointer-events:none;background-repeat:no-repeat}
[data-xingai-choice-box]{background:var(--window-white,#fff)}
[data-xingai-options] button[data-xingai-row]{margin:0;padding:0;border:0;outline:0;background:transparent;color:var(--window-black,#000);text-align:left;white-space:pre}
[data-xingai-options] button[data-xingai-row]:not([data-flash]):is(:hover,:focus-visible):enabled{background:var(--window-blue,#00f);color:var(--window-white,#fff)}
[data-xingai-row] [data-xingai-glyph]{position:relative;top:4px}
[data-xingai-options] button[data-xingai-row][data-flash]{background:var(--window-red,#f00);color:var(--window-white,#fff)}
[data-xingai-surface] button[data-xingai-advance]{position:absolute;inset:0;width:100%;height:100%;border:0;padding:0;opacity:0;cursor:default}
[data-xingai-sand]{background:#ebe0a8;box-shadow:-1px -1px var(--sand-light,#fff5b7),1px 1px var(--sand-shade,#9f8b48),2px 2px var(--sand-shadow,#837037),3px 3px var(--sand-edge,#6a5925)}
[data-xingai-system],[data-xingai-window-modal]{background:#d4d0c8;color:#000;border:1px solid;border-color:#fff #404040 #404040 #fff;box-shadow:inset -1px -1px #808080;font:12px/16px "Xingai Windows",serif}
[data-xingai-system] header,[data-xingai-window-modal] header{background:linear-gradient(90deg,#0a246a 50%,#6994bf 50%);color:white;height:15px;padding-left:4px}
[data-xingai-system] button,[data-xingai-window-modal] button,[data-xingai-window-menu],[data-story-back],[data-xingai-fault] button{background:#d4d0c8;color:#000;border:1px solid;border-color:#fff #404040 #404040 #fff;border-radius:0;box-shadow:inset -1px -1px #808080}
[data-xingai-system] button:active,[data-xingai-window-modal] button:active{border-color:#404040 #fff #fff #404040}
[data-xingai-system] [data-system-option]{box-shadow:none;background:transparent;border:0;text-align:left;padding:0;white-space:nowrap;line-height:12px}
[data-system-option] i{box-sizing:border-box;display:inline-block;width:12px;height:12px;border:1px solid #404040;background:#fff;vertical-align:top;margin-right:6px;text-align:center;line-height:10px;font-style:normal}
[data-system-option][data-radio] i{border-radius:50%}
[data-xingai-label]{position:absolute;top:11px;height:17px;box-sizing:border-box;border:1px solid white;line-height:17px;white-space:nowrap}
[data-xingai-label="title"]{left:0px;width:268px}
[data-xingai-label="place"]{left:277px;width:176px}
[data-xingai-label="chapter"]{inset:0;height:480px;border:0;background:black;display:grid;place-content:center;font-size:64px;line-height:70px;text-align:center}
[data-xingai-caption]{position:absolute;top:360px;left:0;width:640px;height:80px;background:#0008}
[data-xingai-caption] span{white-space:pre}
[data-xingai-fade]{position:absolute;inset:0;background:black;opacity:0}
[data-xingai-window-menu]{position:absolute;bottom:8px;right:8px;font-size:13px}
[data-xingai-surface] :is([data-xingai-sortie-toolbar],[data-xingai-equipment-toolbar],[data-xingai-trade-toolbar]){position:absolute;top:390px;width:50px;height:50px;border:1px solid #fff;background:#d4d0c8 center/48px no-repeat;color:#000;image-rendering:pixelated;font-size:13px;padding:0}
[data-xingai-sortie-toolbar]{left:440px}
[data-xingai-equipment-toolbar]{left:490px}
[data-xingai-trade-toolbar="buy"]{left:540px}
[data-xingai-trade-toolbar="sell"]{left:590px}
[data-xingai-surface] :is([data-xingai-sortie-toolbar],[data-xingai-equipment-toolbar],[data-xingai-trade-toolbar])[style*="background-image"]{color:transparent}
[data-xingai-window-modal]{position:absolute;left:120px;right:120px;top:72px;max-height:340px;display:grid;gap:8px;overflow:auto;z-index:2;padding:8px;pointer-events:auto}
[data-xingai-window-modal] label{display:flex;justify-content:space-between;align-items:center}
[data-xingai-window-modal="trade"]{top:50%;left:50%;right:auto;transform:translate(-50%,-50%);width:452px;gap:4px;padding:4px}
[data-xingai-trade-mode="sell"]{width:317px}
[data-xingai-window-modal="trade"] nav{display:flex;gap:2px}
[data-xingai-window-modal="trade"] button[aria-pressed="true"]{background:#0a246a;color:#fff}
[data-xingai-trade-list]{height:162px;overflow:auto;background:#fff;border:1px inset #aaa}
[data-xingai-trade-list] > :is(button,[data-xingai-trade-fields]){display:grid;grid-template-columns:minmax(0,1fr) 65px 48px;width:100%;text-align:left;padding:1px 4px}
[data-xingai-trade-fields]{position:sticky;top:0;z-index:1;background:#d4d0c8}
[data-xingai-trade-list] span:not(:first-child){text-align:right}
[data-xingai-trade-list] button:disabled{color:#555}
[data-xingai-trade-transaction]:not([hidden]),[data-xingai-window-modal="trade"] footer{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
[data-xingai-trade-transaction] label{gap:4px}
[data-xingai-trade-transaction] input{width:64px;font:inherit}
[data-xingai-window-modal="trade"] footer{justify-content:space-between}
[data-xingai-window-modal="party"]{top:50%;left:50%;right:auto;transform:translate(-50%,-50%);width:460px;gap:5px;padding:4px}
[data-xingai-window-modal][data-xingai-party-mode="inventory"]{width:330px}
[data-xingai-window-modal][data-xingai-party-mode="roster"]{width:540px}
[data-xingai-window-modal="party"] :is(footer,nav){display:flex;gap:3px;align-items:center}
[data-xingai-window-modal="party"] footer>[role="status"]{flex:1}
[data-xingai-window-modal="party"] button[aria-pressed="true"]{background:#0a246a;color:#fff}
[data-xingai-window-modal="party"] button:disabled{color:#555}
[data-xingai-party-list]{height:173px;overflow:auto;background:#fff;border:1px inset #aaa}
[data-xingai-party-list] table{width:100%;border-spacing:0;white-space:nowrap}
[data-xingai-party-list] th{position:sticky;top:0;background:#d4d0c8;font-weight:400}
[data-xingai-party-list] :is(th,td){padding:1px 3px;border-bottom:1px solid #ddd;text-align:right}
[data-xingai-party-list] :is(th,td):first-child{text-align:left}
[data-xingai-party-list] button{width:100%;padding:0 3px;text-align:inherit}
[data-xingai-equipment]{display:grid;grid-template-columns:53% 1fr;gap:6px}
[data-xingai-equipment] fieldset{min-width:0;margin:0;padding:1px 3px 3px}
[data-xingai-equipment] [data-xingai-party-list]{height:217px}
[data-xingai-equipment-person]{display:grid;align-content:start;gap:6px}
[data-xingai-equipment-person] select{max-width:80%}
[data-xingai-equipment-slots]{display:grid;gap:3px}
[data-xingai-equipment-slots] button{text-align:left;min-height:28px}
[data-xingai-window-modal="sortie"]{left:59px;right:59px;top:49px;max-height:none;overflow:visible;grid-template-columns:384px 1fr;gap:4px 8px;padding:4px}
[data-xingai-window-modal="sortie"] header,[data-xingai-window-modal="sortie"] footer{grid-column:1/-1}
[data-xingai-window-modal="sortie"] footer{display:flex;justify-content:flex-end;gap:4px}
[data-xingai-window-modal="sortie"] button:disabled{color:#624f42}
[data-xingai-sortie-roster],[data-xingai-sortie-lineup]{display:grid;background-color:#4a382a;background-size:100% 100%;image-rendering:pixelated;outline:1px solid #606060}
[data-xingai-sortie-roster]{height:222px;grid-template-columns:repeat(8,48px);grid-auto-rows:54px;padding-top:6px;box-sizing:border-box}
[data-xingai-sortie-detail]{padding:4px;align-self:start;border:1px groove #fff;min-height:28px}
[data-xingai-sortie-side]{display:grid;grid-template-rows:1fr auto auto;gap:6px;padding-bottom:4px}
[data-xingai-sortie-sort][aria-pressed="true"]{color:#fff;background:#0a246a}
[data-xingai-sortie-count],[data-xingai-sortie-lineup]{grid-column:1}
[data-xingai-sortie-lineup]{height:96px;grid-template-columns:repeat(10,38px);grid-auto-rows:48px}
[data-xingai-sortie-lineup]>div{background-size:38px;background-position:bottom center;background-repeat:no-repeat}
[data-xingai-window-modal="sortie"] :is([data-xingai-sortie-candidate],[data-xingai-sortie-selected]){position:relative;width:100%;height:100%;background:none;border:0;box-shadow:none;padding:0;color:#fff;text-shadow:0 1px 2px #000,0 0 3px #000}
[data-xingai-sortie-candidate] span:nth-child(2){position:absolute;left:3px;top:20px;color:#a0e0ff}
[data-xingai-sortie-candidate] span:last-child{position:absolute;inset:auto 0 3px;white-space:nowrap}
[data-xingai-sortie-candidate][aria-pressed="true"] span:nth-child(2){color:#ffb040}
[data-xingai-sortie-candidate][aria-pressed="true"]:disabled span:nth-child(2){color:#ffff60}
[data-xingai-sortie-candidate][aria-pressed="true"] [data-xingai-sortie-sprite]{filter:brightness(.6)}
[data-xingai-sortie-sprite]{position:absolute;top:0;left:6px;width:48px;height:48px;transform:scale(.75);transform-origin:top left;background-position:0 -288px;background-repeat:no-repeat}
[data-xingai-sortie-selected] [data-xingai-sortie-sprite]{left:1px}
[data-xingai-surface] [data-story-back]{position:absolute;bottom:8px;left:8px}
[data-xingai-fault]{position:absolute;top:120px;left:110px;right:110px;background:#d4d0c8;color:#000;padding:12px}
[data-xingai-review-end]{position:absolute;inset:0;display:grid;align-content:center;justify-items:center;text-align:center;background:radial-gradient(ellipse at center,#302721,#100f10);color:#f1e5c8;z-index:10}
[data-xingai-review-end] small{color:#d2b985;letter-spacing:2px}
[data-xingai-review-end] h2{margin:16px 0 10px;font:28px/36px "Xingai Windows",serif;letter-spacing:4px}
[data-xingai-review-end] p{max-width:320px;line-height:26px;margin:0 0 24px}
[data-xingai-review-end] button{background:#602d20;color:#fff2d3;border:1px solid #b99a62;padding:7px 28px}
[data-xingai-review-end] button:is(:focus-visible,:hover){outline:1px solid #ecd6a8;outline-offset:3px;background:#783b2c}
`;
