
"""Dotcue second-round browser checks. Python 3.10+ and Playwright/Chromium.
No server, application dependencies, Windows APIs, or actual device capture.
Add --artifacts to regenerate local browser evidence in review/ and icons/.
"""
from argparse import ArgumentParser
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from shutil import which
from subprocess import check_output
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parent
HTML = (ROOT / "index.html").as_uri()
PRINT = {}


def q(page, action):
    return page.locator(f'[data-act="{action}"]').first


def go(page, n, clean=True):
    page.goto(HTML + ("?clean=1" if clean else "") + f"#{n}")
    page.reload()
    page.wait_for_timeout(125)


def box(locator):
    return tuple(round(locator.bounding_box()[k], 2) for k in ("x", "y", "width", "height"))


def pull(page, action, folder):
    with page.expect_download(timeout=18000) as item:
        q(page, action).click()
    download = item.value
    file = folder / Path(download.suggested_filename).name
    download.save_as(file)
    assert file.stat().st_size
    return file


def frame(page):
    b = page.evaluate("document.querySelector('#preview').toDataURL()").split(",", 1)[1]
    return sha256(b64decode(b)).hexdigest()


def stable_error_monitor(page):
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url) if r.url.startswith(("http:", "https:")) else None)
    return errors, requests


def full(browser, temp, assets):
    page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN", accept_downloads=True)
    errors, requests = stable_error_monitor(page)
    E, M, K, L, wait = page.evaluate, page.mouse, page.keyboard, page.locator, page.wait_for_timeout
    click = lambda a: q(page, a).click()
    workflow = []

    def snap(name):
        if assets:
            from PIL import Image
            n = Image.open(BytesIO(page.screenshot(animations="disabled"))).convert("RGB")
            n.thumbnail((770, 500))
            workflow.append(n)
        print("Step:", name, flush=True)

    go(page, 2)
    click("source:1")
    click("pick:1")
    assert E("pendingWindow===1 && selectedWindow===0")
    K.press("Escape")
    assert E("selectedWindow===0 && screenId===2")
    click("source:1")
    click("pick:1")
    click("confirmWindow")
    assert E("selectedWindow===1 && screenId===2")
    before = box(L("#floating .deck"))
    click("device:0")
    assert before == box(L("#floating .deck"))
    click("input:0")
    assert before == box(L("#floating .deck")) and "已开" in q(page, "device:0").inner_text()
    assert all("已关" in q(page, f"device:{i}").inner_text() for i in [1, 2, 3])
    snap("window selection and independent device state")
    K.press("Escape")
    click("fpsMenu")
    click("fps:2")
    assert E("fps===2")
    click("record")
    wait(1240)
    K.press("m")
    click("pause")
    frozen = E("captureTime()")
    wait(875)
    assert E("captureTime()") == frozen
    K.press("m")
    assert E("capture.marks.length") == 1
    snap("paused recording and stationary clock")
    click("pause")
    wait(2090)
    click("mark")
    wait(1050)
    click("stop")
    wait(75)
    points = E("committed.marks")
    length = E("committed.clipMs")
    assert isinstance(length, int) and length > 4000
    assert [p["id"] for p in points] == [1, 2]
    assert 1900 <= points[1]["ms"] - points[0]["ms"] <= 2800, points
    assert points[-1]["ms"] <= length
    assert E("committed.kind===1 && Object.isFrozen(committed) && Object.isFrozen(committed.marks[0])")
    click("bookmark:2")
    assert E("Math.round(pos*1000)") == points[-1]["ms"]
    v0 = E("[committed.focusX,committed.focusY]")
    vrect = L("#preview").bounding_box()
    loc_x, loc_y = vrect["x"] + vrect["width"] * .78, vrect["y"] + vrect["height"] * .42
    M.click(loc_x, loc_y)
    v1 = E("[committed.focusX,committed.focusY]")
    assert v0 != v1 and E("hist.length") == 1
    M.move(loc_x, loc_y)
    M.down()
    M.move(loc_x + 40, loc_y + 16, steps=7)
    assert E("gesture?.moved && !!draft")
    assert E("[committed.focusX,committed.focusY]") == v1
    M.up()
    assert E("hist.length") == 2 and E("[committed.focusX,committed.focusY]") != v1
    click("bookmark:1")
    click("split")
    assert points[0]["ms"] in E("committed.cuts")
    snap("composition overlay and independent marker tracks")
    click("rail:pointer")
    click("bookmark:2")
    assert E("rail==='pointer' && screenId===7")
    click("cue:2.75")
    assert E("rail==='pointer' && pos===2.75")
    click("markList")
    assert L(".marklist button").count() == 2
    click("chooseMark:1")
    assert E("rail==='pointer' && Math.round(pos*1000)===committed.marks[0].ms")
    click("cue:2.75")
    K.press("Escape")
    box1 = box(L("#preview"))
    click("presets")
    assert L(".presetTray").is_visible() and box1 == box(L("#preview"))
    K.press("Escape")
    assert not L(".presetTray").count() and box1 == box(L("#preview"))
    trial = L("#trial").bounding_box()
    M.click(trial["x"] + trial["width"] * .48, trial["y"] + trial["height"] * .42)
    assert E("touchAt>0 && trialPt.length===2")
    snap("pointer studio and hotspot trial")

    def drag(dx, shift=False):
        b = L("#size").bounding_box()
        x = b["x"]+6+(b["width"]-12)*(E("committed.size")-.5)/2.3
        y = b["y"]+b["height"]/2
        if shift:
            K.down("Shift")
        M.move(x,y)
        M.down()
        M.move(x+dx,y,steps=14)
        if shift:
            K.up("Shift")

    click("cue:2.75")
    wait(80)
    initial = frame(page)
    old = E("[metrics.sceneBuilds,metrics.trackBuilds,metrics.previewMounts,hist.length,committed.size]")
    click("play")
    prior = E("pos")
    drag(42)
    changed = E("draft.size")
    assert changed >= 1.70 and E("pos") > prior
    assert E("[metrics.sceneBuilds,metrics.trackBuilds,metrics.previewMounts,hist.length,committed.size]") == old
    M.up()
    click("play")
    assert E("hist.length") == old[-2] + 1 and E("committed.size") == changed
    K.press("Control+z")
    click("cue:2.75")
    wait(80)
    assert frame(page) == initial and E("committed.size") == old[-1]
    drag(42, True)
    fine = E("draft.size")
    assert old[-1] < fine < old[-1]+.24
    K.press("Escape")
    M.up()
    wait(75)
    assert E("draft===null") and frame(page) == initial and E("hist.length") == old[-2]
    L("#size").dblclick()
    L("#manual").fill("2.16")
    K.press("Enter")
    wait(120)
    assert E("committed.size===2.16")
    click("skin:3")
    click("color:2")
    click("remember")
    click("skin:1")
    click("recall")
    assert E("committed.skin===3 && committed.size===2.16")
    click("cue:2.75")
    wait(80)
    styled = frame(page)
    project = pull(page, "save", temp)
    document = __import__("json").loads(project.read_text())
    assert document["settings"]["marks"] == points and document["settings"]["clipMs"] == length
    assert document["settings"]["cuts"] == [points[0]["ms"]]
    click("pointerReset")
    assert E("committed.skin===0")
    with page.expect_file_chooser() as file:
        click("open")
    file.value.set_files(project)
    wait(300)
    assert E("committed.skin===3 && rail==='pointer' && pos===2.75") and frame(page) == styled
    with page.expect_file_chooser() as invalid:
        click("open")
    invalid.value.set_files({"name":"bad.json","mimeType":"application/json","buffer":b'{"format":"dotcue-prototype-v2","settings":{}}'})
    wait(175)
    assert frame(page) == styled and "未改" in L("#msg").inner_text()
    click("go:8")
    click("format:1")
    png = pull(page, "download", temp)
    assert sha256(png.read_bytes()).hexdigest() == styled
    snap("saved, reopened and real PNG download")
    click("format:0")
    click("download")
    wait(250)
    click("abort")
    wait(275)
    assert E("!exporting") and "已取消" in L("#status").inner_text()
    movie = pull(page, "download", temp)
    assert movie.read_bytes()[:4] == b"\x1aE\xdf\xa3"
    probe = ""
    if which("ffprobe"):
        probe = check_output(["ffprobe","-v","error","-count_frames","-select_streams","v:0",
                              "-show_entries","stream=codec_name,width,height,nb_read_frames",
                              "-of","csv=p=0",str(movie)],text=True).strip()
        codec,width,height,count = probe.split(",")
        assert (codec,width,height)==("vp8","1280","720") and int(count)>0
        if which("ffmpeg"):
            check_output(["ffmpeg","-v","error","-i",str(movie),"-f","null","-"])
    snap("actual WebM download after cancel and retry")
    click("leaveExport")
    assert E("rail==='pointer' && screenId===7 && pos===2.75")
    assert not errors and not requests, (errors, requests)
    tallies = E("metrics.inputToDraw.slice()")
    PRINT["flow"] = {"clip_ms":length,"marks":points,"pause_interval_ms":875,"pause_clock_delta_ms":0,
        "slider": [old[-1], changed, fine], "preview_build_delta_during_drag":0,
        "png_sha256":styled, "webm":probe, "batch_count":len(tallies)}
    if assets:
        workflow[0].save(ROOT/"review/workflow.webp","WEBP",save_all=True,append_images=workflow[1:],
                         duration=[1500]*len(workflow),loop=0,quality=75,method=4)
    page.close()


def matrix(browser, assets):
    from PIL import Image
    records, screens = [], []
    names = ("web","ide","desktop")
    for width,height in ((1440,900),(960,600)):
        page=browser.new_page(viewport={"width":width,"height":height},locale="zh-CN")
        errors, requests = stable_error_monitor(page)
        for k,name in enumerate(names):
            go(page,2)
            q(page,"backdrop:"+str(k)).click()
            q(page,"device:0").scroll_into_view_if_needed()
            initial=box(page.locator("#floating .deck"))
            q(page,"device:0").click()
            after=box(page.locator("#floating .deck"))
            assert after==initial and 80<=initial[3]<=100
            if assets and k==2:
                img=Image.open(BytesIO(page.screenshot(animations="disabled"))).convert("RGB")
                img.save(ROOT/"review"/f"devices-{width}.webp","WEBP",quality=83,method=6)
            page.keyboard.press("Escape")
            sides=[]
            for i,(x,y) in enumerate(((18,17),(width-12,height-12))):
                b=page.locator(".deck .grip").bounding_box();p=page.mouse;
                p.move(b["x"]+b["width"]/2,b["y"]+b["height"]/2);p.down();p.move(x,y,steps=8);p.up()
                dragpos=box(page.locator(".deck"))
                q(page,"device:0").click()
                assert box(page.locator(".deck"))==dragpos
                a,b,w,h=box(page.locator(".deviceMenu"))
                side=page.locator(".deviceMenu").get_attribute("data-side")
                assert a>=0 and b>=0 and a+w<=width and b+h<=height and side==("below","above")[i]
                sides.append(side)
                page.keyboard.press("Escape")
                assert box(page.locator(".deck"))==dragpos
            go(page,7)
            q(page,"scene:"+str(k)).click()
            page.wait_for_timeout(100)
            px=box(page.locator("#preview"))
            assert abs(px[2]/px[3]-16/9)<.005
            assert page.locator("#play").is_visible() and page.locator(".ruler").is_visible()
            assert page.evaluate("document.documentElement.scrollWidth===innerWidth && document.documentElement.scrollHeight===innerHeight")
            p1=box(page.locator("#preview"))
            q(page,"presets").click()
            assert p1==box(page.locator("#preview")) and page.locator(".presetTray").is_visible()
            page.keyboard.press("Escape")
            assert page.evaluate("rail==='pointer' && committed.kind==="+str(k))
            if assets:
                img=Image.open(BytesIO(page.screenshot(animations="disabled"))).convert("RGB")
                img.save(ROOT/"review"/f"{name}-{width}.webp","WEBP",quality=83,method=6)
                img.thumbnail((430,279));screens.append(img)
            records.append({"viewport":[width,height],"theme":name,"dock":initial,"menu_open":after,
                            "edge_sides":sides,"canvas":px})
        go(page,7,clean=False)
        records.append({"viewport":[width,height],"theme":"review-nav-visible","canvas":box(page.locator("#preview"))})
        assert not errors and not requests, (errors,requests)
        page.close()
    if assets:
        plate=Image.new("RGB",(1308,568),"#171713")
        for i,img in enumerate(screens):
            x=(i%3)*436+6;y=(i//3)*284+(284-img.height)//2
            plate.paste(img,(x,y))
        plate.save(ROOT/"review/matrix.webp","WEBP",quality=84,method=6)
    PRINT["matrix"]=records

def long_marker_and_profile(browser):
    page=browser.new_page(viewport={"width":960,"height":600},device_scale_factor=1.5,reduced_motion="reduce")
    go(page,2)
    q(page,"device:1").click()
    x,y,w,h=box(page.locator(".deviceMenu"))
    assert x>=0 and y>=0 and x+w<=960 and y+h<=600 and page.evaluate("devicePixelRatio===1.5")
    page.keyboard.press("Escape")
    q(page,"record").click()
    # Accelerate the simulated clock by 9.2 s; no machine clock or real devices are touched.
    page.evaluate("capture.start-=9200")
    q(page,"mark").click()
    q(page,"stop").click()
    assert page.evaluate("committed.marks[0].ms>=9200 && committed.marks[0].ms<=committed.clipMs")
    q(page,"bookmark:1").click()
    assert page.evaluate("pos>=9.2")
    q(page,"rail:pointer").click()
    q(page,"skin:2").click()
    q(page,"remember").click()
    stored=page.evaluate("styleOrigin")
    if stored=="本浏览器":
        page.reload()
        page.keyboard.press("7")
        assert page.evaluate("styleMemo.skin===2")
    else:
        assert stored=="本次会话",stored
    PRINT["style_memory"] = stored
    PRINT["long_marker_ms"] = 9200
    page.close()

def assets(browser):
    from PIL import Image
    page=browser.new_page(viewport={"width":1440,"height":900},locale="zh-CN")
    review=ROOT/"review"
    def save(name):
        image=Image.open(BytesIO(page.screenshot(animations="disabled"))).convert("RGB")
        image.save(review/(name+".webp"),"WEBP",quality=86,method=6)
    for n,name in enumerate("brand recorder picker devices recording studio pointer export".split(),1):
        go(page,n)
        if n==4:q(page,"input:0").click()
        if n==5:
            page.wait_for_timeout(350)
            q(page,"mark").click()
        if n==6:
            page.evaluate("seek(.75)")
        page.wait_for_timeout(95)
        save(name)
    # Genuine renders of the running synthetic camera at 8 fps for the README.
    go(page,7)
    frames=[]
    for i in range(64):
        data=page.evaluate("t=>{const a=cv(480,270);paint(a,t,committed);return a.toDataURL()}",i/8)
        frames.append(Image.open(BytesIO(b64decode(data.split(",")[1]))).convert("RGB"))
    frames[0].save(review/"motion.webp","WEBP",save_all=True,append_images=frames[1:],
                   duration=125,loop=0,quality=74,method=4)
    go(page,2)
    for _ in range(28):
        page.keyboard.press("Tab")
        if page.evaluate("document.activeElement.matches('.recKey')"):break
    assert page.evaluate("document.activeElement.matches('.recKey:focus-visible')")
    page.keyboard.down("Space")
    page.wait_for_timeout(130)
    assert page.evaluate("document.activeElement.matches(':active')")
    save("pressed")
    page.keyboard.up("Space")

    folder=ROOT/"icons"
    dark="#2b2923"
    put=lambda n,s:(folder/n).write_text(s+"\n")
    svg=lambda val:val.replace('aria-hidden="true"','role="img" aria-label="Dotcue"').replace("<svg","<svg xmlns=\"http://www.w3.org/2000/svg\"",1)
    put("dotcue.svg",svg(page.evaluate("mark(256)")))
    put("dotcue-small.svg",svg(page.evaluate("mark(24)")))
    put("dotcue-mono.svg",svg(page.evaluate("mark(256,"+repr(dark)+")")))
    put("dotcue-mono-light.svg",svg(page.evaluate("mark(256,'#f2efe3')")))
    put("dotcue-wordmark.svg",svg(page.evaluate("wordmark()").replace(' stroke="currentColor"',' stroke="#292620"')))
    page.evaluate("""()=>{
        document.documentElement.style.background='transparent';document.documentElement.style.colorScheme='normal';document.body.style.background='transparent';
        document.body.innerHTML='<div id="ip" style="position:absolute;top:0;left:0"></div>';
    }""")
    sizes=(16,24,32,48,64,128,256)
    encoded=[]
    for n in sizes:
        page.evaluate("n=>{const box=document.getElementById('ip');box.innerHTML=mark(n);box.firstElementChild.style.display='block'}",n)
        raster=Image.open(BytesIO(page.locator("#ip svg").screenshot(omit_background=True)))
        assert raster.size==(n,n) and raster.mode=="RGBA" and raster.getpixel((0,0))[3]==0, (n,raster.size,raster.mode,raster.getpixel((0,0)))
        b=BytesIO();raster.save(b,"PNG");encoded.append(b.getvalue())
    # Write exact native rasterizations; the small contour is not just the 256 px image scaled down.
    from struct import pack
    ptr=6+16*len(encoded);dirs=[];data=[]
    for n,tr in zip(sizes,encoded):
        dirs.append(pack("<BBBBHHII",n%256,n%256,0,0,1,32,len(tr),ptr))
        ptr+=len(tr);data.append(tr)
    ico=folder/"dotcue.ico"
    ico.write_bytes(pack("<HHH",0,1,len(sizes))+b"".join(dirs+data))
    assert Image.open(ico).ico.sizes()=={(n,n) for n in sizes}
    page.close()

if __name__=="__main__":
    p=ArgumentParser();
    p.add_argument("--chromium",help="Path to existing Chromium; defaults to Playwright Chromium")
    p.add_argument("--artifacts",action="store_true",help="Write synthetic browser frames and icons")
    p.add_argument("--gallery-only",action="store_true",help="Generate images/matrix with no timed capture/export test")
    args=p.parse_args()
    with sync_playwright() as kit, TemporaryDirectory() as temp:
        browser=kit.chromium.launch(headless=True,executable_path=args.chromium)
        PRINT["chromium"]=browser.version
        try:
            if not args.gallery_only:full(browser,Path(temp),args.artifacts)
            matrix(browser,args.artifacts)
            long_marker_and_profile(browser)
            if args.artifacts:assets(browser)
        finally:
            browser.close()
    print(__import__("json").dumps(PRINT,ensure_ascii=False,indent=2))

