(() => {
  'use strict';
  let db, keyTask;
  function getKey() {
    if (!db) return Promise.resolve('');
    if (!keyTask) keyTask = Promise.resolve(db.from('fs_map_settings').select('browser_key').eq('id',true).maybeSingle())
      .then(({data,error}) => {
        if (error) keyTask = null;
        return data?.browser_key || '';
      }).catch(() => { keyTask = null; return ''; });
    return keyTask;
  }
  function passToProvider(endpoint, signal) {
    return new Promise((resolve,reject) => {
      const frame = document.createElement('iframe');
      const channel = new MessageChannel();
      frame.hidden = true;
      frame.title = '필지 조회';
      frame.setAttribute('sandbox','allow-scripts');
      frame.src = new URL('./vworld-frame.html', document.baseURI).href;
      const timer = setTimeout(() => finish(null, new Error('필지 서비스 응답이 늦어요. 다시 검색해 주세요.')),12000);
      function finish(value,error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        channel.port1.close(); channel.port2.close(); frame.remove();
        if (error) reject(error); else resolve(value);
      }
      const abort = () => finish(null,new DOMException('조회 취소','AbortError'));
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener('abort',abort,{once:true});
      channel.port1.onmessage = event => {
        const response = event.data?.reply?.response;
        if (!response) finish(null,new Error('브이월드에 연결하지 못했어요.'));
        else if (response.status === 'ERROR') finish(null,new Error('브이월드 조회 오류 · '+String(response.error?.code || '요청 실패').slice(0,80)));
        else finish(event.data.reply);
      };
      frame.onload = () => frame.contentWindow.postMessage(endpoint.href,'*',[channel.port2]);
      frame.onerror = () => finish(null,new Error('필지 조회 화면을 열지 못했어요.'));
      document.body.append(frame);
    });
  }
  async function request(kind, args, signal, testKey) {
    const key = testKey || await getKey();
    if (!key) throw new Error('관리자가 지도 설정에서 브이월드 개발키를 등록하면 필지를 조회할 수 있어요.');
    const fields = {version:'2.0',format:'json',crs:'EPSG:4326',key,domain:location.origin,callback:'parcelReply'};
    let path;
    if (kind === 'search' && typeof args.query === 'string') {
      path = 'search';
      const category = args.category === 'road' ? 'road' : 'parcel';
      Object.assign(fields,{service:'search',request:'search',type:'address',category,query:args.query.slice(0,180),size:'50',page:'1'});
    } else if (kind === 'geometry') {
      path = 'data';
      Object.assign(fields,{service:'data',request:'GetFeature',data:'LP_PA_CBND_BUBUN',geometry:'true',attribute:'true',size:'10'});
      if (/^\d{19}$/.test(args.pnu || '')) fields.attrFilter = 'pnu:=:'+args.pnu;
      else if (Number.isFinite(args.lon) && Number.isFinite(args.lat)) fields.geomFilter = 'POINT('+args.lon+' '+args.lat+')';
      else throw new Error('필지 번호를 확인해 주세요.');
    } else throw new Error('조회할 주소를 입력해 주세요.');
    const endpoint = new URL('/req/'+path,'https://api.vworld.kr');
    endpoint.search = new URLSearchParams(fields).toString();
    return passToProvider(endpoint,signal);
  }
  function initialize(client,admin) {
    db = client;
    const button = document.getElementById('vworldSettings');
    button.hidden = !admin;
    if (!admin) return;
    button.onclick = () => {
      const dialog = document.createElement('dialog');
      const form = document.createElement('form');
      const heading = document.createElement('h2');
      heading.textContent = '브이월드 지도 설정';
      const label = document.createElement('label');
      label.textContent = '지도 도메인으로 발급받은 개발키 또는 운영키';
      const input = document.createElement('input');
      input.type = 'password'; input.autocomplete = 'off'; input.required = true;
      input.maxLength = 100; input.spellcheck = false; label.append(input);
      const note = document.createElement('p');
      note.textContent = '한 번 저장하면 승인된 팀원이 같은 키로 필지를 조회하고 상세지도를 볼 수 있어요.';
      const status = document.createElement('p'); status.setAttribute('role','status');
      const setup = document.createElement('div');
      setup.hidden = true;
      const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = '최초 설정 SQL 복사';
      copy.onclick = async () => {
        try {
          const res = await fetch(new URL('./vworld-setup.sql',document.baseURI));
          if (!res.ok) throw Error();
          await navigator.clipboard.writeText(await res.text());
          status.textContent = '복사했어요. 수파베이스에서 붙여넣고 Run을 누른 뒤 다시 저장하세요.';
        } catch {status.textContent = '최초 설정 SQL 파일을 열어 내용을 직접 복사해 주세요.';}
      };
      const sqlLink = document.createElement('a'); sqlLink.target = '_blank'; sqlLink.rel = 'noopener noreferrer';
      sqlLink.href = 'https://supabase.com/dashboard/project/tdpbhgtozhrlereosiek/sql/new';
      sqlLink.textContent = '수파베이스 SQL Editor 열기';
      const fileLink = document.createElement('a'); fileLink.href = './vworld-setup.sql'; fileLink.target = '_blank'; fileLink.rel = 'noopener';
      fileLink.textContent = 'SQL 파일 보기';
      setup.append(copy,' ',sqlLink,' · ',fileLink);
      const save = document.createElement('button'); save.textContent = '연결 확인하고 저장'; save.className = 'primary';
      const close = document.createElement('button'); close.type = 'button'; close.textContent = '닫기';
      close.onclick = () => dialog.close();
      const actions = document.createElement('div'); actions.className = 'actions'; actions.append(save,close);
      form.append(heading,label,note,status,setup,actions); dialog.append(form); document.body.append(dialog);
      const controller = new AbortController();
      dialog.addEventListener('close',() => {controller.abort(); input.value=''; dialog.remove();},{once:true});
      form.onsubmit = async event => {
        event.preventDefault();
        const key = input.value.trim();
        if (!/^[A-Za-z0-9-]{12,100}$/.test(key)) {status.textContent='발급받은 키 전체를 붙여넣어 주세요.'; return;}
        save.disabled = true;
        try {
          status.textContent = '브이월드에서 키를 확인하고 있어요…';
          await request('search',{query:'서울특별시 종로구 세종로 1'},controller.signal,key);
          const {error} = await db.rpc('fs_set_map_browser_key',{new_key:key});
          if (error) {
            if (error.code === 'PGRST202') {
              setup.hidden = false;
              throw new Error('수파베이스 SQL Editor에서 최초 설정 SQL을 먼저 실행해 주세요.');
            }
            throw new Error('팀 설정을 저장할 수 없어요. 관리자 로그인 상태를 확인해 주세요.');
          }
          keyTask = Promise.resolve(key);
          input.value = ''; dialog.close(); location.reload();
        } catch (err) { if (!controller.signal.aborted) status.textContent = err.message; }
        finally { save.disabled = false; }
      };
      dialog.showModal(); input.focus();
    };
  }
  window.FieldVWorld = {getKey,request,initialize};
})();
