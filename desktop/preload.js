const{contextBridge,ipcRenderer,webUtils}=require('electron'),i=(c)=>(...a)=>ipcRenderer.invoke(c,...a);
contextBridge.exposeInMainWorld('native',{load:i('load'),trash:i('trash'),wpDir:i('wpDir'),wpLoad:i('wpLoad'),wpSave:i('wpSave'),wpAdd:i('wpAdd'),wpDel:i('wpDel'),saveIdx:i('save'),pickDir:i('pickDir'),scan:i('scan'),read:i('read'),copy:i('copy'),pathOf:f=>webUtils.getPathForFile(f)});
