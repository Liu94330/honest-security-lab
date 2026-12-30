// Small shared UI primitives. Only internal markup is accepted by the HTML slots.
(() => {
  'use strict';
  const paths = {
    dashboard:'M3 4h7v7H3z M14 4h7v5h-7z M3 15h7v5H3z M14 13h7v7h-7z',
    bell:'M5 10a7 7 0 0 1 14 0v4l2 4H3l2-4z M10 21h4 M12 2v1',
    alert:'M10.4 4a1.9 1.9 0 0 1 3.2 0l8 14a1.8 1.8 0 0 1-1.6 2.7H4A1.8 1.8 0 0 1 2.4 18z M12 9v5 M12 17h.01',
    list:'M8 5h13 M8 12h13 M8 19h13 M3 5h.5 M3 12h.5 M3 19h.5',
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    layers:'m2 7 10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
    box:'m3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4l9 5',
    chart:'M4 20h17 M6 16v-5m6 5V4m6 12V8',
    adjust:'M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    lock:'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 15v2',
    key:'M14 14a6.2 6.2 0 1 0-4-4l-8 8v4h4v-3h3z M16 8h.3',
    shield:'M12 2 3.5 5v6Q4 18 12 22q8-4 8.5-11V5z M8.5 11.5l2.4 2.4 4.8-5',
    deny:'M12 2 3.5 5v6Q4 18 12 22q8-4 8.5-11V5z M9.5 9l5 5m0-5-5 5',
    activity:'M2 12h5l3-9 4 18 3-9h5',
    trash:'M3 6h18M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7m4-7v7',
    upload:'M12 15V3m-5 5 5-5 5 5 M4 14v6h16v-6',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
    calendar:'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16',
    info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v5m0-9h.01',
    arrow:'M3 12h17m-6-6 6 6-6 6',next:'m9 6 6 6-6 6',prev:'m15 6-6 6 6 6',
    down:'m6 9 6 6 6-6',close:'m6 6 12 12M18 6 6 18',plus:'M5 12h14M12 5v14',
    check:'m4 12 5 5L20 6',play:'M6 4v16l14-8z',menu:'M3 5h18M3 12h18M3 19h18',
    search:'M16 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0 M15 15l6 6',
    edit:'M4 16 17 3l4 4L8 20l-5 1z M14 6l4 4',
    refresh:'M4 9a8.5 8.5 0 0 1 15-3l2 3 M21 4v5h-5 M20 15A8.5 8.5 0 0 1 5 18l-2-3 M3 20v-5h5',
    link:'m9 15 6-6 M8 12l-3 3a3.6 3.6 0 0 0 5 5l4-4 M16 12l3-3a3.6 3.6 0 0 0-5-5l-4 4',
    user:'M16 8a4 4 0 1 0-8 0 4 4 0 0 0 8 0M4 21v-2a8 5 0 0 1 16 0v2',
    panel:'M3 4h18v16H3z M9 4v16',file:'M6 2h8l5 5v15H6z M14 2v6h5 M9 12h7m-7 4h4',
    flask:'M8 3h8m-6 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8'
  };
  const icon=(name,size=18)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name]||paths.info}"/></svg>`;
  const escapeMap={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>escapeMap[c]);
  const heading=(title,sub='',buttons='')=>`<div class="heading between"><div><h1>${esc(title)}</h1><div class="subtitle">${sub}</div></div><div class="row">${buttons}</div></div>`;
  const dialog=document.querySelector('#overlay');
  function modal(title,contents,extraClass='') {
    dialog.className=extraClass;
    dialog.innerHTML=`<div class="dialog-title between"><h2 id="modal-heading">${esc(title)}</h2><button class="bare" aria-label="关闭" data-act="close">${icon('close',21)}</button></div><div class="dialog-body">${contents}</div>`;
    if(!dialog.open) dialog.showModal();
    dialog.scrollTop=0;
  }
  function close(){
    dialog.close();
    dialog.replaceChildren();
  }
  let timer;
  function toast(text) {
    const target=document.getElementById('message');
    clearTimeout(timer);
    target.textContent=text;
    target.classList.add('visible');
    timer=setTimeout(()=>target.classList.remove('visible'),3200);
  }
  globalThis.UI={icon,esc,heading,modal,close,toast};
})();
