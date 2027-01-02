/** The look of the customer window. Its own colours: outside the app there is no theme to follow. */
export const windowCss = `
.cw{color-scheme:light;min-height:100vh;background:#f4f5f6;color:#1a1d21;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.cw *{box-sizing:border-box}:where(.cw p,.cw h1,.cw h2,.cw h3){margin:0}
.cw header{background:#fff;border-bottom:1px solid #dfe2e6}
.cw-head,.cw main{max-width:760px;margin:0 auto;padding:16px}
.cw-head{display:flex;align-items:center;gap:14px}.cw-head img{max-height:44px;max-width:120px;object-fit:contain}.cw-head>div{flex:1;min-width:0}
.cw-from{color:#5a626c;font-size:13px}.cw h1,.cw h2,.cw h3{font-weight:700}.cw h1{font-size:20px;line-height:1.25}.cw h2{font-size:17px;margin:20px 0 2px}.cw h3{font-size:15px}
.cw-card{background:#fff;border:1px solid #dfe2e6;border-radius:10px;padding:14px 16px;margin-top:10px}
.cw-card.need{border-color:#d08a00;border-left-width:4px}
.cw-row{display:flex;align-items:flex-start;gap:12px}.cw-grow{flex:1;min-width:0;overflow-wrap:anywhere}.cw-right{text-align:right;white-space:nowrap}
.cw-colour{padding:12px 0 2px}.cw-colour+.cw-colour{margin-top:10px;border-top:1px solid #eceef0}
.cw-shade{font-weight:600}.cw-sub{color:#5a626c;font-size:13px}.cw-sub b{color:#1a1d21}
.cw-dot{flex:none;width:26px;height:26px;border-radius:50%;border:1px solid #b9bfc6}
.cw-track{margin:10px 0 6px}.cw-bar{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}.cw-bar span{height:7px;border-radius:4px;background:#e2e5e8}.cw-bar .on{background:#0f8a5f}.cw-bar .now{background:#1f6fd1}.cw-bar .yours{background:#d08a00}
.cw-track p{margin-top:5px;font-weight:600;font-size:14px;color:#1a5cb0}.cw-track p.cw-ok{color:#0b6b49}.cw-track p.cw-need{color:#8a5a00}
.cw-btn{min-height:44px;padding:0 16px;border-radius:8px;border:1px solid #b9bfc6;background:#fff;color:#1a1d21;font:inherit;font-weight:600;cursor:pointer}
.cw-btn:disabled{opacity:.55;cursor:default}.cw-btn.go{background:#0f7a55;border-color:#0f7a55;color:#fff}.cw-btn.picked{border:2px solid #1f6fd1;background:#eaf2fc}
.cw-quiet{min-height:36px;padding:0 12px;font-size:13px}
.cw-btn:focus-visible,.cw a:focus-visible,.cw summary:focus-visible,.cw input:focus-visible,.cw textarea:focus-visible{outline:2px solid #1f6fd1;outline-offset:2px;border-radius:8px}
.cw-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.cw label{display:block;margin-top:12px;font-size:13px;font-weight:600}.cw input,.cw textarea{display:block;width:100%;margin-top:4px;padding:10px 12px;border:1px solid #b9bfc6;border-radius:8px;background:#fff;color:#1a1d21;font:inherit;font-size:16px;font-weight:400}
.cw-count{display:inline-block;min-width:24px;margin-left:8px;padding:0 7px;border-radius:12px;background:#8a5a00;color:#fff;font-size:14px;text-align:center}
.cw-option{margin-top:12px;padding-top:12px;border-top:1px solid #eceef0}
.cw-said{margin-top:8px;padding:10px 12px;border-radius:8px;background:#e9f6f0;color:#0b5c3f;font-weight:600}
.cw-warn{color:#8a5a00;font-weight:600;font-size:13px}.cw-err{color:#b3261e;font-weight:600;margin-top:10px}
.cw-fold{margin-top:18px}.cw-fold summary{cursor:pointer;font-weight:600;font-size:16px;padding:8px 0;min-height:44px;display:flex;align-items:center}.cw-fold summary::after{content:"Show";margin-left:auto;font-size:13px;color:#1a5cb0}.cw-fold[open] summary::after{content:"Hide"}
.cw-chat{margin-top:12px;border-top:1px solid #eceef0}.cw-chat summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-weight:600;font-size:14px;color:#1a5cb0}.cw-chat summary::before{content:"+";width:18px}.cw-chat[open] summary::before{content:"−"}
.cw-write{margin-top:20px}.cw-chat.as-button{margin-top:10px;border-top:0}.cw-chat.as-button summary{width:fit-content;min-height:44px;padding:0 16px;border:1px solid #b9bfc6;border-radius:8px;background:#fff;color:#1a1d21;font-size:15px;list-style:none}.cw-chat.as-button summary::-webkit-details-marker{display:none}.cw-chat.as-button summary::before{content:none}.cw-chat.as-button[open]{padding:14px 16px;border:1px solid #dfe2e6;border-radius:10px;background:#fff}.cw-chat.as-button[open] summary::after{content:"Close";margin-left:14px;font-size:13px;font-weight:400;color:#5a626c}
.cw-talk{max-height:320px;overflow-y:auto;padding:4px 0}.cw-msg{width:fit-content;max-width:88%;margin-top:8px;padding:8px 12px;border-radius:10px;background:#eef0f2}.cw-msg.me{margin-left:auto;background:#eaf2fc}.cw-text{white-space:pre-wrap;overflow-wrap:anywhere}
.cw label.cw-tick{display:flex;align-items:center;gap:8px;min-height:32px;font-weight:400}.cw label.cw-tick input{width:18px;height:18px;margin:0}
.cw-line{padding:10px 0;color:inherit;text-decoration:none}.cw-line+.cw-line{border-top:1px solid #eceef0}.cw-open{color:#1a5cb0;font-weight:600}
.cw-empty{padding:28px 0;text-align:center;color:#5a626c}.cw-foot{margin:28px 0 12px;font-size:12px;color:#5a626c;text-align:center}
`;
