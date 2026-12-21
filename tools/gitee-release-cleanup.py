#!/usr/bin/env python3
"""清理 Gitee Release 过旧附件，只保留最近 N 个版本。Token 只从本机凭据读取。"""
import json, os, re, subprocess, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "tools" / "gitee-release-assets.json"
KEEP = int(os.environ.get("NOCHAT_GITEE_KEEP", "2"))
API = "https://gitee.com/api/v5/repos/dkj8/nochat-app"
def version_key(tag):
    nums = re.findall(r"\d+", tag or "")
    return tuple(int(x) for x in nums[:3]) if len(nums) >= 3 else (0,0,0)
def load_manifest():
    return json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {"releases":{}}
def save_manifest(m):
    MANIFEST.write_text(json.dumps(m,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
def gitee_token():
    p=Path(os.environ["USERPROFILE"])/".git-credentials"
    for line in p.read_text(encoding="utf-8",errors="replace").splitlines():
        m=re.match(r"https://([^@]+)@gitee\.com/?",line)
        if m and ":" in m.group(1): return m.group(1).split(":",1)[1]
    raise RuntimeError("gitee credential not found")
def delete_asset(release_id, asset_id, token, dry):
    if dry: return 204
    out=Path(os.environ["TEMP"])/f"gitee_delete_{release_id}_{asset_id}.tmp"
    cmd=["curl.exe","-sS","-o",str(out),"-w","%{http_code}","--noproxy","*","--connect-timeout","15","--max-time","60","-X","DELETE",f"{API}/releases/{release_id}/attach_files/{asset_id}?access_token={token}"]
    r=subprocess.run(cmd,capture_output=True,text=True)
    if r.returncode!=0: raise RuntimeError("curl failed")
    return int(r.stdout.strip())
def main():
    args=sys.argv[1:] or ["run"]; m=load_manifest()
    if args[0]=="add":
        tag,rid,aid,name=args[1:5]
        rel=m["releases"].setdefault(tag,{"release_id":int(rid),"assets":[]})
        rel["assets"].append({"id":int(aid),"name":name,"deleted":False}); save_manifest(m)
        print("added",tag,aid,name); return
    dry=args[0]=="dry-run"; token=gitee_token()
    releases=sorted(m["releases"].items(),key=lambda kv:version_key(kv[0]),reverse=True)
    keep=set(tag for tag,_ in releases[:KEEP]); print("keep:",", ".join(keep))
    for tag,rel in releases:
        if tag in keep: continue
        for asset in rel.get("assets",[]):
            if asset.get("deleted"): continue
            code=delete_asset(rel["release_id"],asset["id"],token,dry)
            if code in (200,204):
                asset["deleted"]=True; print("deleted",tag,asset["id"],asset["name"])
            else: print("FAILED",tag,asset["id"],asset["name"],"http",code)
    if not dry: save_manifest(m)
    print("done")
if __name__=="__main__": main()
