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
[data-xingai-battle-goal-frame]{background-color:#111938;background-repeat:repeat;background-blend-mode:multiply;box-shadow:inset 0 0 0 2px #0d0d26,inset 0 0 0 3px #8c7338,inset 0 0 0 4px #f2d98c}
[data-xingai-battle-goal-frame][style*="background-image"]{background-color:rgba(0,0,26,.25)}
[data-xingai-system]{box-sizing:border-box}
[data-xingai-system],[data-xingai-window-modal]{background:#d4d0c8;color:#000;border:1px solid;border-color:#fff #404040 #404040 #fff;box-shadow:inset -1px -1px #808080;font:12px/16px "Xingai Windows",serif}
[data-xingai-system] header,[data-xingai-window-modal] header{background:linear-gradient(90deg,#0a246a 50%,#6994bf 50%);color:white;height:15px;padding-left:4px}
[data-xingai-system] button,[data-xingai-window-modal] button,[data-xingai-window-menu],[data-story-back],[data-xingai-fault] button{background:#d4d0c8;color:#000;border:1px solid;border-color:#fff #404040 #404040 #fff;border-radius:0;box-shadow:inset -1px -1px #808080}
[data-xingai-system] button:active,[data-xingai-window-modal] button:active{border-color:#404040 #fff #fff #404040}
[data-xingai-training-choice]{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:max-content;max-width:608px;max-height:454px;display:grid;overflow:auto;padding:8px 4px;background-color:#121a38eb;color:#fff;border:2px solid #8c7338;box-shadow:inset 0 0 0 1px #f2d98c,0 0 0 1px #0d0d26;background-blend-mode:multiply;image-rendering:pixelated}
[data-xingai-training-choice] :is(header,button){box-sizing:border-box;height:24px;line-height:24px;padding:0 12px;text-align:left;white-space:nowrap;text-shadow:1px 1px #000c}
[data-xingai-training-choice] header{color:#ffeb8c}
[data-xingai-training-choice] button{border:0;background:transparent;color:inherit}
[data-xingai-training-choice] button:hover,[data-xingai-training-choice]:not(:has(button:hover)) button:focus{background:#f2bf4059;outline:0}
[data-xingai-training]{z-index:2}
[data-xingai-training-box],[data-xingai-training-result]{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);box-sizing:border-box}
[data-xingai-training-box]{width:387px;height:366px}
[data-xingai-training][data-training-mode="2"] [data-xingai-training-box]{height:275px}
[data-xingai-training-box] header{position:absolute;inset:2px 2px auto;height:18px;line-height:18px;background:linear-gradient(90deg,#0a246a 50%,#3a6ea5 50%)}
[data-xingai-training-picture]{position:absolute;left:4px;top:23px;background:#000;image-rendering:pixelated;box-shadow:-1px -1px #808080,1px 1px #fff}
[data-xingai-training-round]{position:absolute;left:341px;top:24px;width:33px;height:13px;line-height:13px;text-align:center;background:#fff;box-shadow:-1px -1px #808080,1px 1px #fff}
[data-xingai-training-round]::before{content:"回合数";position:absolute;right:41px;white-space:nowrap}
[data-xingai-training-panels]{position:absolute;left:3px;top:175px;display:flex;gap:6px}
[data-xingai-training-fighter]{box-sizing:border-box;width:144px;height:160px;min-width:0;margin:0;padding:0 9px;border:1px solid #808080;box-shadow:1px 1px #fff}
[data-xingai-training][data-training-mode="2"] [data-xingai-training-fighter]{height:69px}
[data-xingai-training-fighter] legend{padding:0 3px;line-height:13px}
[data-xingai-training-identity]{display:flex;justify-content:space-between;height:20px;white-space:nowrap}
[data-xingai-training-gauge]{display:flex;justify-content:space-between;align-items:start;height:15px;line-height:12px;white-space:nowrap}
[data-xingai-training-gauge] span{box-sizing:border-box;width:103px;height:12px;padding-left:2px;background:linear-gradient(90deg,var(--gauge-color) var(--gauge-percent),#fff var(--gauge-percent));border:1px solid;border-color:#808080 #fff #fff #808080;line-height:10px}
[data-xingai-training-gauge]:nth-of-type(n+5) span{width:97px}
[data-xingai-training-commands]{position:absolute;left:301px;top:148px;display:grid;gap:0;width:73px}
[data-xingai-training-commands] button{height:22px}
[data-xingai-training-commands] button:disabled{color:#808080}
[data-xingai-training-commands] [data-xingai-training-command="flee"]{position:absolute;top:162px;width:100%}
[data-xingai-training][data-training-mode="2"] [data-xingai-training-commands]{top:49px;gap:22px}
[data-xingai-training][data-training-mode="2"] [data-xingai-training-command="flee"]{position:static}
[data-xingai-training][data-training-entry="script"][data-training-mode="1"] [data-xingai-training-box]{left:calc(50% - 194px);transform:translateY(-50%)}
[data-xingai-training][data-training-entry="script"][data-training-mode="1"] [data-xingai-training-commands]{left:302px;width:72px;gap:32px}
[data-xingai-training-result]:not([hidden]){display:grid;justify-items:center;align-content:space-between;width:220px;height:96px;padding:14px 10px 12px;background:#d4d0c8;color:#000;border:2px solid;border-color:#fff #404040 #404040 #fff;font:12px/16px "Xingai Windows",serif}
[data-xingai-training-result] button{width:60px;height:22px;background:#d4d0c8;border:1px solid;border-color:#fff #404040 #404040 #fff;border-radius:0}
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
[data-xingai-history]{max-height:280px;overflow:auto;overflow-wrap:anywhere}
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
[data-xingai-window-modal][data-xingai-party-mode="equipment"]{right:auto;transform:none;display:block;max-height:none;overflow:hidden;padding:0;border:3px outset #d4d0c8;box-shadow:none}
[data-xingai-party-mode="equipment"] header{height:16px;line-height:16px;background:linear-gradient(90deg,#0a246a 50%,#6887b2 50%)}
[data-xingai-party-mode="equipment"] :is(button,select){padding:0;border-radius:0;color:#000}
[data-xingai-party-mode="equipment"] button:disabled{color:#808080}
[data-xingai-party-mode="equipment"] :is([data-xingai-party-done],button:not([data-xingai-warehouse-slot],[data-xingai-equipment-slot])){white-space:nowrap;font-size:11px}
[data-xingai-party-mode="equipment"] button[data-xingai-party-done]{font-size:12px}
[data-xingai-equipment-control],[data-xingai-equipment-icon]{box-sizing:border-box}
[data-xingai-equipment-control="warehouse-frame"]::before,[data-xingai-equipment-control="slot-frame"]::before{content:"";position:absolute;inset:6px 0 0;border:1px solid #808080;box-shadow:1px 1px #fff,inset 1px 1px #fff;pointer-events:none}
[data-xingai-equipment-control="warehouse-frame"] span{position:absolute;left:6px;top:-1px;background:#d4d0c8;padding:0 2px;line-height:14px}
[data-xingai-equipment-control="divider"]{background:#808080;box-shadow:1px 0 #fff}
[data-xingai-equipment-control="warehouse"]{background:#fff;box-shadow:inset 1px 1px #808080,inset -1px -1px #fff;--warehouse-columns:26.7% 13.5% 8% 12.5% 13.5% minmax(0,1fr)}
[data-xingai-warehouse-headings],[data-xingai-warehouse-row]{display:grid;grid-template-columns:var(--warehouse-columns);height:var(--warehouse-row)}
[data-xingai-warehouse-headings]{position:absolute;top:var(--warehouse-inset);left:var(--warehouse-inset);right:var(--warehouse-inset);background:#d4d0c8}
[data-xingai-warehouse-rows]{position:absolute;inset:calc(var(--warehouse-inset) + var(--warehouse-row)) var(--warehouse-inset) var(--warehouse-inset);overflow:auto}
/* Dlg66.ListView reserves a 16-pixel strip for the vertical scrollbar. */
[data-xingai-warehouse-rows]::-webkit-scrollbar{width:16px}
[data-xingai-warehouse-rows]::-webkit-scrollbar-track:vertical{background:#e0e0e0}
[data-xingai-warehouse-rows]::-webkit-scrollbar-thumb:vertical{background:#d4d0c8;border:1px solid;border-color:#fff #404040 #404040 #fff}
[data-xingai-warehouse-row]{position:relative}
[data-xingai-warehouse-row]:is([data-selected],:focus-within){background:#0a246a;color:#fff}
[data-xingai-warehouse-row]:has(button:disabled){color:#808080}
[data-xingai-warehouse-row] button:disabled{pointer-events:none}
[data-xingai-warehouse-headings] span,[data-xingai-warehouse-row]>span:not([data-xingai-equipment-icon]){z-index:1;padding:0 4px;line-height:var(--warehouse-row);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
[data-xingai-warehouse-headings] span{border:1px solid;border-color:#fff #404040 #404040 #fff}
[data-xingai-warehouse-headings] span:nth-child(2),[data-xingai-warehouse-headings] span:nth-child(6),[data-xingai-warehouse-row]>span:nth-child(3),[data-xingai-warehouse-row]>span:last-child{text-align:center}
[data-xingai-warehouse-headings] span:nth-child(n+3):nth-child(-n+5),[data-xingai-warehouse-row]>span:nth-child(n+4):nth-child(-n+6){text-align:right}
[data-xingai-window-modal] button[data-xingai-warehouse-slot]{position:absolute;inset:0;width:100%;background:none;box-shadow:none;border:0;color:inherit;text-align:left;padding-left:22px;line-height:var(--warehouse-row);white-space:nowrap}
[data-xingai-warehouse-row]>[data-xingai-equipment-icon]{position:relative;justify-self:start;width:16px;height:16px;margin:1px 0 0 2px;pointer-events:none}
[data-xingai-party-mode="equipment"] [data-xingai-equipment-control="person"]{background:#fff;border:1px inset #d4d0c8;padding:0 2px;font-size:12px}
[data-xingai-equipment-control="face"],[data-xingai-equipment-control="stat"],[data-xingai-equipment-control="class"],[data-xingai-equipment-control="skills"],[data-xingai-equipment-control="description"],[data-xingai-equipment-icon="large"],[data-xingai-equipment-progress]>span{box-shadow:inset 1px 1px #808080,inset -1px -1px #fff}
[data-xingai-equipment-control="face"]{background:#000}
[data-xingai-equipment-control="face"]>span,[data-xingai-equipment-icon="large"]>span{position:absolute;inset:1px}
[data-xingai-equipment-control="face"]>span,[data-xingai-equipment-icon]{background:center/contain no-repeat;image-rendering:pixelated}
[data-xingai-equipment-icon="large"]>span{background:center/contain no-repeat}
[data-xingai-equipment-control="stat"],[data-xingai-equipment-control="level"]{text-align:right;padding-right:2px;line-height:13px}
[data-xingai-equipment-control="class"]{text-align:center;line-height:13px}
[data-xingai-equipment-control="skills"]{background:#fff;padding:3px 7px;white-space:pre-line;overflow:auto}
[data-xingai-equipment-control="description"]{padding:3px 4px;white-space:pre-wrap;overflow:auto}
[data-xingai-window-modal] button[data-xingai-equipment-slot]{background:transparent;border:0;box-shadow:none;text-align:left;color:inherit}
[data-xingai-equipment-slot]>span{position:absolute;white-space:nowrap;pointer-events:none}
[data-xingai-equipment-slot-title]{left:5px;top:1px}
[data-xingai-equipment-slot-separator]{font-size:0}
[data-xingai-equipment-slot-separator]::before{content:"：";font-size:12px}
[data-xingai-equipment-icon="large"]{left:5px;top:19px;width:31px;height:31px}
[data-xingai-equipment-progress]{left:41px;top:18px;font-size:11px}
[data-xingai-equipment-progress]>span{display:inline-block;width:51px;padding:0 2px;box-sizing:border-box;text-align:right;font-size:10px;line-height:11px;background:linear-gradient(90deg,#e7dd00 var(--equipment-progress),transparent var(--equipment-progress)) center/ calc(100% - 4px) 7px no-repeat}
[data-xingai-equipment-bonus]{left:41px;top:35px}
[data-xingai-equipment-special]{left:5px;top:52px}
[data-xingai-equipment-control="feedback"]{pointer-events:none}
[data-xingai-window-modal="sortie"]{right:auto;display:block;max-height:none;overflow:visible;padding:0;border:3px outset #d4d0c8;box-shadow:none;box-sizing:border-box}
[data-xingai-window-modal="sortie"] header{height:16px;line-height:16px;background:linear-gradient(90deg,#0a246a 50%,#6888ba 50%)}
[data-xingai-window-modal="sortie"] button{padding:0}
[data-xingai-window-modal="sortie"] button:disabled{color:#808080}
[data-xingai-sortie-roster],[data-xingai-sortie-lineup]{background-color:#4a382a;background-size:100% 100%;image-rendering:pixelated;outline:1px solid #808080;transform:scale(var(--sortie-scale));transform-origin:top left;overflow:hidden}
[data-xingai-sortie-count]{white-space:pre;display:flex;align-items:center}
[data-xingai-sortie-lineup]>div{background-size:50px 50px;background-position:1px 13px;background-repeat:no-repeat}
[data-xingai-window-modal="sortie"] :is([data-xingai-sortie-candidate],[data-xingai-sortie-selected],[data-xingai-sortie-sort]){background:none;border:0;box-shadow:none;color:#fff;line-height:16px;text-shadow:1px 1px #000,-1px -1px #000,1px -1px #000,-1px 1px #000}
[data-xingai-sortie-candidate] span{pointer-events:none}
[data-xingai-sortie-candidate] span:nth-child(2){position:absolute;left:-6px;top:30px;color:#a0e0ff}
[data-xingai-sortie-candidate] span:last-child{position:absolute;top:47px;left:24px;transform:translateX(-50%);white-space:nowrap}
[data-xingai-sortie-candidate][data-xingai-sortie-hovered]:not([data-xingai-sortie-forced]) span:last-child{color:#ffff60}
[data-xingai-sortie-candidate][aria-pressed="true"] span:nth-child(2){color:#ffb040}
[data-xingai-sortie-candidate][data-xingai-sortie-forced] span:nth-child(2){color:#ffff60}
[data-xingai-sortie-candidate][aria-pressed="true"] [data-xingai-sortie-sprite]{filter:brightness(.6)}
[data-xingai-sortie-sprite]{position:absolute;top:0;left:0;width:48px;height:48px;background-position:0 -288px;background-repeat:no-repeat;pointer-events:none}
[data-xingai-sortie-selected]{position:absolute;inset:0;width:100%;height:100%}
[data-xingai-sortie-selected] [data-xingai-sortie-sprite]{left:1px;top:1px}
[data-xingai-window-modal="sortie"] :is([data-xingai-sortie-candidate],[data-xingai-sortie-sort]){font-size:14px}
[data-xingai-sortie-sort]{z-index:1}
[data-xingai-sortie-sort] span{position:absolute;left:2px;top:4px;width:100%;height:100%;background:#0000ff52;color:#c8c8c8;pointer-events:none}
[data-xingai-sortie-sort][aria-pressed="true"] span{color:#ffff60}
[data-xingai-sortie-sort]:active span{text-indent:2px;line-height:18px}
[data-xingai-sortie-info]:not([hidden]){box-sizing:border-box;white-space:nowrap;display:flex;align-items:center}
[data-xingai-sortie-info="group"]{border:1px solid #808080;box-shadow:1px 1px #fff}
[data-xingai-sortie-info="group"] span{position:absolute;top:-8px;left:5px;background:#d4d0c8;padding:0 2px;line-height:13px}
[data-xingai-sortie-info="text"]{padding-left:2px}
[data-xingai-sortie-info="value"]{justify-content:flex-end;padding-right:2px}
[data-xingai-sortie-info="face"],[data-xingai-sortie-info="bar"]{border:1px solid;border-color:#808080 #fff #fff #808080}
[data-xingai-sortie-info="face"]>div{width:100%;height:100%;background:center/contain no-repeat;image-rendering:pixelated}
[data-xingai-sortie-info="bar"]:not([hidden]){background:linear-gradient(90deg,var(--sortie-bar-color) var(--sortie-bar-fill),transparent var(--sortie-bar-fill)) content-box;padding:1px}
[data-xingai-surface] [data-story-back]{position:absolute;bottom:8px;left:8px}
[data-xingai-fault]{position:absolute;top:120px;left:110px;right:110px;background:#d4d0c8;color:#000;padding:12px}
html[data-xingai-phase="battle-turn"] #GameCanvas{touch-action:none}
[data-battle-hud],[data-battle-overlay]{position:absolute;inset:0;pointer-events:none}
[data-battle-overlay]{overflow:hidden}
[data-battle-cell]{position:absolute;width:48px;height:48px;box-sizing:border-box;border:1px solid transparent;background-clip:padding-box}
[data-battle-highlight="move"]{background-color:rgba(64,115,255,.32)}
[data-battle-highlight="attack"],[data-battle-highlight="strategy"],[data-battle-highlight="item"],[data-battle-highlight="siege"],[data-battle-highlight="skill"]{background-color:rgba(255,64,51,.30)}
[data-battle-highlight="exchange"]{background-color:rgba(64,190,140,.32)}
[data-battle-highlight="selected"]{border:2px solid #ffda73}
[data-battle-selectable]{box-shadow:inset 0 -2px rgba(255,230,134,.72)}
[data-battle-detail],[data-xingai-surface] [data-battle-actions]{background:rgba(18,26,56,.93);border:1px solid #0d0d26;box-shadow:inset 0 0 0 1px #8c7338,inset 0 0 0 2px #f2d98c,1px 2px 3px #0009;text-shadow:1px 1px #000}
[data-battle-round]{position:absolute;right:6px;top:56px;background:#0009;padding:2px 7px;font-size:14px}
[data-battle-detail]{position:absolute;right:6px;bottom:6px;box-sizing:border-box;width:300px;min-height:102px;padding:8px;display:grid;grid-template-columns:80px 1fr;gap:7px;font-size:12px}
[data-battle-detail][hidden]{display:none}
[data-battle-detail][data-side="left"]{left:6px;right:auto;bottom:37px}
[data-battle-detail] canvas{grid-column:1;grid-row:1;width:80px;height:80px;image-rendering:pixelated}
[data-battle-detail]>div{grid-column:2;grid-row:1}
[data-battle-identity]{display:flex;justify-content:space-between;gap:4px;line-height:18px}
[data-battle-identity] strong{color:#ffeb8c;font-size:14px}
[data-battle-identity] [data-battle-side="1"]{color:#9fff9f}
[data-battle-identity] [data-battle-side="2"]{color:#ff8c80}
[data-battle-resource]{display:grid;grid-template-columns:14px minmax(0,1fr) 54px;gap:4px;align-items:center}
[data-battle-resource] progress{appearance:none;width:100%;height:10px;border:1px solid #ccba7a;background:#181818;overflow:hidden}
[data-battle-resource] progress::-webkit-progress-bar{background:#181818}
[data-battle-resource] progress::-webkit-progress-value{background:#e64033}
[data-battle-resource="mp"] progress::-webkit-progress-value{background:#4c80ff}
[data-xingai-surface] [data-battle-actions]{position:absolute;left:6px;top:6px;padding:4px;display:grid;min-width:76px;max-width:154px;gap:2px;font-size:14px}
[data-xingai-surface] [data-battle-actions][data-mode="dialog"]{left:50%;top:50%;transform:translate(-50%,-50%);min-width:180px;max-width:260px;max-height:300px;padding:8px}
[data-xingai-surface] [data-battle-actions][data-mode="target"]{display:flex;align-items:center;max-width:260px;gap:5px}
[data-battle-actions] p{margin:3px 4px}
[data-battle-actions] [data-battle-choices]{overflow:auto;max-height:230px;display:grid;gap:2px}
[data-xingai-surface] [data-battle-actions][data-battle-ability-menu]{display:block;width:var(--battle-ability-width);height:var(--battle-ability-height);min-width:0;max-width:none;max-height:none;padding:0;border:0;box-shadow:inset 0 0 0 1px #0d0d26,inset 0 0 0 2px #8c7338,inset 0 0 0 3px #f2d98c;background-image:var(--battle-ability-pattern);background-size:48px 48px;image-rendering:pixelated;isolation:isolate;font:16px/24px "Xingai Windows",serif}
[data-battle-ability-menu]::before{content:"";position:absolute;inset:1px;border:1px solid #8c7338;box-shadow:inset 0 0 0 1px #f2d98c;background:rgba(0,0,26,.25);z-index:-1}
[data-battle-ability-menu] p{position:absolute;top:10px;left:18px;margin:0;color:#ffeb8c;white-space:pre}
[data-battle-ability-menu] [data-battle-choices]{display:block;position:absolute;left:4px;right:4px;max-height:none;scrollbar-width:none;scroll-snap-type:y mandatory}
[data-battle-ability-menu] [data-battle-choices] button{display:block;width:100%;height:24px;padding:0 28px 0 14px;border:0;background:none;color:#fff;text-align:left;white-space:pre;text-overflow:ellipsis;overflow:hidden;scroll-snap-align:start}
[data-battle-ability-menu] [data-battle-choices] button:not(:disabled):is(:hover,:focus-visible){background:rgba(242,191,64,.35);outline:none}
[data-battle-ability-menu] [data-battle-choices] button:disabled{color:#8c8c99}
[data-battle-ability-menu] [data-battle-command="back"]{position:absolute;top:10px;right:4px;height:24px}
[data-battle-system-menu]{display:grid;gap:2px}
[data-battle-system-menu] button{white-space:nowrap}
[data-battle-panel="settings"] label{display:flex;align-items:center;gap:6px;margin:4px}
[data-xingai-surface] [data-battle-actions] button{background:#1f305c;color:#fff7d4;border:1px solid #8c7338;border-radius:0;text-align:left;padding:1px 6px;line-height:19px}
[data-xingai-surface] [data-battle-actions] button:enabled:is(:hover,:focus-visible){color:#fff;background:#535341;outline:1px solid #f2d98c;outline-offset:-1px}
[data-xingai-surface] [data-battle-actions] button:disabled{color:#a1a3ac;background:#17223b}
[data-xingai-surface] [data-battle-tools]{position:absolute;top:6px;left:108px;display:flex;gap:3px}
[data-xingai-surface] [data-battle-tools] button,[data-xingai-surface] [data-battle-overview] button{background:#1f305c;color:#fff7d4;border:1px solid #8c7338;border-radius:0;padding:1px 5px;font-size:12px;line-height:18px}
[data-xingai-surface] [data-battle-tools] button:enabled:is(:hover,:focus-visible){color:#fff;background:#535341;outline:1px solid #f2d98c;outline-offset:-1px}
[data-xingai-surface] [data-battle-tools] button:disabled{color:#a1a3ac}
[data-xingai-surface] [data-battle-fast-forward]{position:absolute;bottom:8px;left:93px;background:#1f305c;color:#fff7d4;border:1px solid #8c7338;border-radius:0;padding:1px 7px;font-size:13px;line-height:18px}
[data-battle-result-layer]{position:absolute;inset:0;overflow:hidden}
[data-xingai-surface] [data-battle-start-banner]{position:absolute;top:24px;left:0;right:0;text-align:center;pointer-events:none;font:48px/1 "Xingai Windows",serif;-webkit-text-stroke:4px #000;paint-order:stroke fill}
[data-xingai-surface] [data-battle-reward]{position:absolute;inset:0;overflow:hidden}
[data-battle-reward-title]{position:absolute;left:0;right:0;margin:0;text-align:center;white-space:pre;pointer-events:none;font:48px/1 "Xingai Windows",serif;-webkit-text-stroke:4px #000;paint-order:stroke fill}
[data-xingai-surface] [data-battle-reward-advance]{position:absolute;inset:0;width:100%;height:100%;padding:0;border:0;opacity:0}
[data-xingai-surface] [data-battle-result-panel]{position:absolute;width:192px;height:144px;pointer-events:none;font:16px/16px "Xingai Windows",serif;text-shadow:1px 1px #000;white-space:pre}
[data-battle-result-panel] canvas{position:absolute;inset:0;image-rendering:pixelated}
[data-battle-result-panel] span{position:absolute}
[data-xingai-surface] [data-battle-fast-forward][aria-pressed="true"]{background:#726039;color:#fff}
[data-xingai-surface] [data-battle-overview]{position:absolute;right:4px;top:4px;min-width:100px;background:#182957;border:1px solid #aa9357;box-shadow:1px 2px 3px #000a;padding:2px}
[data-battle-overview] header{display:flex;justify-content:space-between;align-items:center;padding-left:4px;background:#1f305c;color:#fff7d4;font-size:12px;cursor:move;touch-action:none}
[data-battle-overview-map]{position:relative;width:max-content;overflow:hidden}
[data-battle-overview-map]{touch-action:none;cursor:grab}
[data-battle-overview-map]:active{cursor:grabbing}
[data-battle-overview-map]:focus-visible{outline:1px solid #ffda73;outline-offset:-1px}
[data-battle-overview-map] canvas{display:block;image-rendering:pixelated}
[data-battle-overview-frame]{position:absolute;box-sizing:border-box;border:1px solid #fff;pointer-events:none}
[data-xingai-surface] [data-battle-actions]:has([data-battle-panel]){min-width:260px;max-width:380px}
[data-battle-panel]{white-space:pre-wrap;overflow:auto;max-height:240px}
[data-battle-panel] p:first-child{color:#ffeb8c}
[data-battle-terrain]{position:absolute;right:6px;bottom:6px;padding:4px 8px;background:rgba(18,26,56,.93);border:1px solid #8c7338;font-size:12px}
[data-battle-terrain][data-side="left"]{left:6px;right:auto;bottom:37px}
[data-battle-detail] small{display:block;line-height:16px}
[data-battle-terrain-detail]{color:#e7dfb0}
[data-battle-status]{color:#ffd3ac}
[data-battle-resource="morale"] progress::-webkit-progress-value{background:#dca732}
[data-battle-unit-hp]{position:absolute;bottom:0;left:4px;width:38px;height:5px;accent-color:#62c76a}
[data-battle-unit-status]{position:absolute;top:0;left:0;color:#ffd3ac;background:#182957d9;font-size:10px;line-height:12px;white-space:nowrap}
`;

export const slotPickerStyles = `
[data-xingai-slot-picker]{box-sizing:border-box;width:min(486px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:10px;background:#121a38;color:#fff;border:2px solid #8c7338;box-shadow:inset 0 0 0 1px #f2d98c,0 0 0 1px #0d0d26;font:15px/1.25 "Xingai Windows",serif}
[data-xingai-slot-picker]::backdrop{background:#0008}
[data-xingai-slot-picker] header{padding:4px 8px 8px;color:#ffeb8c;font-size:18px}
[data-xingai-slot-picker] button{box-sizing:border-box;color:inherit;background:transparent;border:1px solid transparent;font:inherit;cursor:pointer}
[data-xingai-slot-picker] button:is(:hover,:focus-visible):enabled{border-color:#c5aa67;background:#f2bf4059;outline:0}
[data-xingai-slot-picker] button:disabled{color:#abb0bd;cursor:default}
[data-xingai-slot]{display:grid;width:100%;grid-template-columns:1.7em minmax(0,1fr) auto;align-items:center;gap:8px;padding:4px 8px;min-height:28px;text-align:left}
[data-xingai-slot-picker] [data-xingai-slot="-1"]{grid-template-columns:auto minmax(0,1fr) auto;color:#ffeb8c;border-bottom-color:#8c7338;margin-bottom:3px}
[data-xingai-slot] span:nth-child(2){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-xingai-slot] time{font-size:.85em;font-variant-numeric:tabular-nums;white-space:nowrap}
[data-xingai-slot-status]{margin:6px 8px;min-height:1.25em;color:#ffeb8c}
[data-xingai-slot-picker] [data-xingai-slot-close]{display:block;margin-left:auto;border-color:#8c7338;padding:4px 14px}
`;
