(() => {
  globalThis.__agyResolveNativeBindings = function (declaredNames=[]) {
    const entries=Object.entries(Object.getOwnPropertyDescriptors(globalThis)).filter(([,d])=>'value' in d).map(([name,d])=>({name,value:d.value}));
    const seen=new Set(entries.map(e=>e.name));
    for(const name of declaredNames)if(/^[A-Za-z_$][\w$]*$/.test(name)&&!seen.has(name)){
      try{entries.push({name,value:(0,eval)(name)});seen.add(name);}catch{}
    }
    const callable=value=>{try{for(let i=0;i<3&&value&&typeof value!=='function';i++){
      if(value.$$typeof===Symbol.for('react.forward_ref'))value=value.render;
      else if(value.$$typeof===Symbol.for('react.memo'))value=value.type;
      else return null;
    }return typeof value==='function'?value:null;}catch{return null;}};
    const body=value=>{const fn=callable(value);return fn?Function.prototype.toString.call(fn):'';};
    const functions=entries.filter(e=>e.name!=='__agyResolveNativeBindings').map(e=>({...e,callable:callable(e.value),source:body(e.value)})).filter(e=>e.source);
    const names={},bindings={B:globalThis.React},missing=[],warnings=[];
    const match=test=>{
      const matches=functions.filter(e=>test(e.source,e.value));
      return [...new Map(matches.map(e=>[e.callable,e])).values()];
    };
    const find=(key,test)=>{
      const unique=match(test);
      if(unique.length!==1){missing.push(`${key} (${unique.map(e=>e.name).join(',')||'missing'})`);return;}
      names[key]=unique[0].name;bindings[key]=unique[0].value;
    };
    // Hooks into a single feature: a miss disables that feature instead of the whole plugin.
    const findSoft=(key,test)=>{
      const unique=match(test);
      if(unique.length!==1){warnings.push(`${key} (${unique.map(e=>e.name).join(',')||'missing'})`);return;}
      names[key]=unique[0].name;bindings[key]=unique[0].value;
    };
    // Destructured props of a component, or null when the signature is not a plain `({...})` pattern.
    const propList=s=>/^(?:function\s*[\w$]*\s*)?\(\{([^}]*)\}\)\s*(?:=>|\{)/.exec(s)?.[1]??null;
    const forwardsRest=list=>/(?:^|,)\s*\.\.\.[\w$]+\s*$/.test(list);
    // Antigravity 2.35.x and 2.23.1 fingerprints. 2.23.1 has no mobile sheet, splits Button into a helper
    // and drops the agy-card class; each alternative was checked to match exactly one function in 2.23.1.
    find('HC',s=>s.includes('defaultOpen:')&&s.includes('matchTriggerWidth:')&&(s.includes('disableMobileSheet:')||s.includes('openOnMouseDown:')&&s.includes('startDragTracking:')));
    find('IC',s=>s.includes('startDragTracking:')&&s.includes('popover-trigger-element')&&s.includes('asChild:'));
    find('JC',s=>s.includes('arrowNavigable:')&&s.includes('matchTriggerWidth:')&&(s.includes('scrollContainerClassName:')||s.includes('collisionAvoidance:')||s.includes('contentRef.current=')));
    find('KC',s=>s.includes('asChild:')&&s.includes('isMobile:')&&s.includes('setIsOpen:')&&!s.includes('openOnMouseDown:')&&s.length<900);
    find('GC',s=>s.includes('tooltipPlace:')&&s.includes('secondaryAction:')&&s.includes('main-row-trigger'));
    find('Uy',s=>s.includes('computedAriaLabel:')&&s.includes('asChild:')&&(s.includes('paddingClassName:')||s.includes('combinedClassName:')));
    find('XP',s=>s.includes('onCheckedChange:')&&s.includes('role:"switch"')&&(s.includes('aria-describedby')||s.includes('"aria-checked"')));
    find('UP',s=>/^\(\{label:/.test(s)&&s.includes('rightElement:')&&s.includes('extraContent:')&&s.includes('descriptionId:')&&!s.includes('options:'));
    find('TP',s=>s.includes('rounded-xl border border-border overflow-hidden divide-y divide-border')&&s.length<400);
    find('VP',s=>s.includes('headerRight:')&&s.includes('defaultCollapsed:')&&s.includes('forceExpanded:'));
    find('dq',s=>s.startsWith('({name:')&&s.includes('google-symbols')&&s.includes('Icon'));
    find('k0',s=>s.startsWith('({trigger:')&&s.includes('triggerVisible:')&&s.includes('onCollapseComplete:')&&s.includes('defaultExpanded:'));
    find('Sy',(s,v)=>v.displayName==='CompactTooltipBaseUi');
    find('kT',s=>s.includes('ownsHighlight:')&&s.includes('onHighlightExit:')&&s.includes('onSearchQueryChange:'));
    find('lT',s=>s.includes('asChild:')&&s.includes('openOnHover:')&&s.includes('closeDelay:')&&s.includes('"data-no-drag"')&&s.length<1000);
    find('mT',s=>s.includes('pad:')&&s.includes('alignOffset:')&&s.includes('keepMounted:')&&(s.includes('collisionBoundary:')||s.includes('finalFocus:')&&s.includes('anchor:')));
    find('nT',s=>s.includes('highlighted:')&&s.includes('selected:')&&s.includes('action:')&&s.includes('description:')&&(s.includes('managedHighlight:')||s.includes('ownsHighlight')));
    const toasts=match(s=>s.includes('showNotification')&&s.includes('plainTextFallback:')&&s.includes('autoDismissMs:')&&s.includes('primaryActionLabel:'));
    if(toasts.length===1){bindings.um=toasts[0].value;names.um=toasts[0].name;}
    findSoft('HU',s=>s.includes('sourceTrajectoryStepInfo?.stepIndex')&&s.length<150);
    // Same body as the native helper in 2.23.1 and 2.35.x; keeps turn indexing working if the fingerprint drifts.
    if(typeof bindings.HU!=='function')bindings.HU=metadata=>metadata?.sourceTrajectoryStepInfo?.stepIndex??-1;
    findSoft('resolve',s=>s.includes('lookupCustomModelInfo')&&s.includes('customModelInfoOverride')&&(s.includes('checkpointConfig=void 0')||s.includes('.customModelInfoOverride=')&&s.includes('CascadeConfigSchema,'))&&s.length<900);
    findSoft('segment',s=>s.includes('getStepRendererConfig:')&&s.includes('hasBeenCollapsed:')&&s.includes('leadingSteps:'));
    findSoft('menu',s=>/^function\s+[\w$]+\(\w+,\{onRenameClick:/.test(s)&&s.includes('onCreateGroup:')&&(s.includes('onRestoreClick:')||s.includes('onArchiveClick:')));
    const holder=key=>entries.filter(e=>{try{return e.value&&typeof e.value==='object'&&Object.getOwnPropertyDescriptor(e.value,key)?.value;}catch{return false;}});
    const schemas=holder('CascadeConfigSchema');
    if(schemas.length===1){bindings.I=schemas[0].value;names.I=schemas[0].name;}else missing.push('protobuf schemas');
    // Model enum names give agent chats a stable model id next to the picker label.
    const modelHolders=holder('ModelOrAliasSchema');
    if(modelHolders.length===1&&modelHolders[0].value.Model&&typeof modelHolders[0].value.Model==='object'){bindings.ModelEnum=modelHolders[0].value.Model;names.ModelEnum=modelHolders[0].name;}
    const annSchemas=holder('ConversationAnnotationsSchema');
    if(annSchemas.length===1){bindings.YF=annSchemas[0].value;names.YF=annSchemas[0].name;}
    const modals=match(s=>s.startsWith('({children:')&&s.includes('closeButtonPosition:')&&s.includes('scrollToBottomOnOpen:'));
    if(modals.length===1){bindings.Wz=modals[0].value;names.Wz=modals[0].name;}
    const sidebarBuilders=match(s=>s.includes('onlyShowFirstFewConvos')&&s.includes('show-more-')&&s.includes('See all ('));
    if(sidebarBuilders.length===1){bindings.sidebarItems=sidebarBuilders[0].value;names.sidebarItems=sidebarBuilders[0].name;}
    const findOptional=(key,test)=>{
      const unique=match(test);
      if(unique.length===1){names[key]=unique[0].name;bindings[key]=unique[0].value;}
    };
    findOptional('MUa',s=>s.includes('ContextScopeItemSchema')&&s.includes('absoluteUri:')&&!s.includes('switch(')&&s.length<220&&/^\s*function\s+[\w$]+\(\w+,\w+\)\{[\w$]+\(\w+,/.test(s));
    findOptional('Shd',s=>s.includes('ContextScopeItemSchema')&&/scopeItem:\{case:[A-Za-z_$]/.test(s)&&s.includes('absoluteUri:')&&!s.includes('switch(')&&s.length<200);
    findOptional('Gy',s=>s.includes('.isCollapsed()')&&s.includes('.insertNodes(')&&s.includes('discrete:!0')&&s.length<300);
    findOptional('createProjectMsg',s=>s.includes('projectResources:{resources:')&&s.includes('isWorkspaceOnly:')&&s.includes('fileAccessPolicy:')&&s.length<400);
    findOptional('markdown',s=>s.includes('plannerResponse')&&s.includes('latexFeature')&&(s.includes('disableBrowserPreview:')||s.startsWith('({cascadeId:')&&/context:[\w$]+="plannerResponse"/.test(s)));
    // Agent chats: the hooks the native composer uses to start a chat in a folder and to resolve the
    // send config (model, auto-execution policy, command lists, artifact review). A miss disables only agent chats.
    findSoft('chatStart',s=>s.includes('No agent client available to start conversation')&&s.includes('sendConvoToProjectConfig'));
    findSoft('chatConfig',s=>s.includes('No base config available')&&s.includes('useCoreDirect=!0'));
    findSoft('chatAgentSpec',s=>/^function\s*[\w$]*\(\{conversationId:[\w$]+,cascadeConfig:[\w$]+,autonomousMode:/.test(s)&&s.includes('customAgentSpec:'));
    findSoft('chatReviewMode',s=>s.includes('getProjectArtifactReviewMode')&&s.includes('ARTIFACT_REVIEW_MODE')&&s.length<300);
    const clone=bindings.resolve&&body(bindings.resolve).match(/=([\w$]+)\([\w$]+\.CascadeConfigSchema,/);
    const cloneValue=clone&&entries.find(e=>e.name===clone[1])?.value;
    if(typeof cloneValue==='function'){bindings.tc=cloneValue;names.tc=clone[1];}
    else if(bindings.resolve){warnings.push('protobuf clone');names.resolve=undefined;delete bindings.resolve;}
    find('Wb',s=>s.includes('.$typeName=')&&s.includes('.members')&&s.includes('oneof')&&s.includes('Object.create'));
    bindings.VD=options=>globalThis.createFileRoute('/powertools')(options);
    if(typeof globalThis.createFileRoute!=='function')missing.push('route factory');
    // Only used to restore an edited draft after a failed send.
    findSoft('IJ',s=>s.includes('._dirtyElements')&&s.includes('._dirtyLeaves')&&s.includes('._parsed=!0')&&s.includes('JSON.parse'));
    findSoft('LN',s=>s.includes('JSON.stringify')&&s.includes('version:1')&&(s.includes('contextScope')&&s.includes('chunk.case')||s.includes('singleParagraph')&&s.includes('type:"root"')));
    if(missing.length)throw Error('Antigravity compatibility: '+missing.join('; '));
    // 2.23.1 builds directory mentions with the same {absoluteUri} PathScopeItem shape it uses for files.
    if(typeof bindings.Shd!=='function'&&typeof bindings.Gy==='function'){
      const common=holder('ContextScopeItemSchema');
      if(common.length===1){
        const scopeSchema=common[0].value.ContextScopeItemSchema;
        bindings.Shd=(kind,uri)=>{
          if(kind!=='file'&&kind!=='directory')throw Error('Unsupported scope item: '+kind);
          return bindings.Wb(scopeSchema,{scopeItem:{case:kind,value:{absoluteUri:uri}}});
        };
        names.Shd='(scope item fallback)';
      }
    }
    // Popover content and settings rows in 2.23.1 do not forward DOM attributes; the plugin selects its
    // own popovers and rows by data-testid, so re-apply those attributes on the rendered host element.
    const R=globalThis.React;
    const jcProps=propList(body(bindings.JC));
    if(R&&jcProps&&jcProps.includes('children:')&&!forwardsRest(jcProps)){
      const RawContent=bindings.JC,hostAttrs=['data-testid','role','aria-label'];
      bindings.JC=function AgyPopoverContent(props){
        const {children,...rest}=props,attrs={};
        for(const key of hostAttrs)if(rest[key]!==undefined){attrs[key]=String(rest[key]);delete rest[key];}
        const signature=JSON.stringify(attrs);
        const ref=R.useCallback(el=>{const host=el?.parentElement;if(host)for(const [key,value] of Object.entries(attrs))host.setAttribute(key,value);},[signature]);
        if(signature==='{}')return R.createElement(RawContent,rest,children);
        return R.createElement(RawContent,rest,R.createElement('div',{ref,style:{display:'contents'}},children));
      };
      names.JC+='+attrs';
    }
    const upProps=propList(body(bindings.UP));
    if(R&&upProps&&upProps.includes('rightElement:')&&!forwardsRest(upProps)&&!upProps.includes('"data-testid"')){
      const RawRow=bindings.UP;
      bindings.UP=function AgySettingRow(props){
        const {'data-testid':testId,...rest}=props,row=R.createElement(RawRow,rest);
        return testId===undefined?row:R.createElement('div',{'data-testid':testId},row);
      };
      names.UP+='+testid';
    }
    const xpProps=propList(body(bindings.XP));
    if(R&&xpProps&&xpProps.includes('onCheckedChange:')&&!forwardsRest(xpProps)&&!xpProps.includes('"aria-describedby"')){
      const RawSwitch=bindings.XP;
      bindings.XP=function AgySwitch(props){
        const {'aria-describedby':describedBy,...rest}=props;
        const ref=R.useCallback(el=>{const button=el?.querySelector?.('[role="switch"]');if(button&&describedBy)button.setAttribute('aria-describedby',describedBy);},[describedBy]);
        if(!describedBy)return R.createElement(RawSwitch,rest);
        return R.createElement('span',{ref,style:{display:'contents'}},R.createElement(RawSwitch,rest));
      };
      names.XP+='+describedby';
    }
    bindings.warnings=warnings;
    bindings.names={resolve:names.resolve,segment:names.segment,menu:names.menu,sidebarItems:names.sidebarItems};
    return {bindings,names,warnings};
  };
})();
