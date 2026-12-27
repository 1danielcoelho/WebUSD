"""Writes the built-in sample scene to public/sample.

It is small, but split up the way real scenes are, so that every part of the
app has something to show: sublayers, references, a payload, variants, an
instancer, a skinned and animated mesh, textures, lights and cameras.

    uv run --with usd-core --with pillow --python 3.12 tools/make_sample.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw
from pxr import Gf, Kind, Sdf, Usd, UsdGeom, UsdLux, UsdShade, UsdSkel, Vt

OUT = Path(__file__).resolve().parent.parent / "public" / "sample"
START, END = 1, 96


def new_stage(name, default=None):
    path = OUT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    stage = Usd.Stage.CreateNew(path.as_posix())
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    UsdGeom.SetStageMetersPerUnit(stage, 1)
    if default:
        stage.SetDefaultPrim(stage.DefinePrim(default, "Xform"))
    return stage


def material(stage, path, **inputs):
    mat = UsdShade.Material.Define(stage, path)
    surface = UsdShade.Shader.Define(stage, f"{path}/Surface")
    surface.CreateIdAttr("UsdPreviewSurface")
    for name, value in inputs.items():
        kind = Sdf.ValueTypeNames.Color3f if isinstance(value, tuple) else Sdf.ValueTypeNames.Float
        surface.CreateInput(name, kind).Set(value)
    mat.CreateSurfaceOutput().ConnectToSource(surface.ConnectableAPI(), "surface")
    return mat, surface


def textured(stage, mat_path, surface, file, wrap="repeat"):
    st = UsdShade.Shader.Define(stage, f"{mat_path}/St")
    st.CreateIdAttr("UsdPrimvarReader_float2")
    st.CreateInput("varname", Sdf.ValueTypeNames.String).Set("st")
    tex = UsdShade.Shader.Define(stage, f"{mat_path}/Color")
    tex.CreateIdAttr("UsdUVTexture")
    tex.CreateInput("file", Sdf.ValueTypeNames.Asset).Set(file)
    tex.CreateInput("sourceColorSpace", Sdf.ValueTypeNames.Token).Set("sRGB")
    tex.CreateInput("wrapS", Sdf.ValueTypeNames.Token).Set(wrap)
    tex.CreateInput("wrapT", Sdf.ValueTypeNames.Token).Set(wrap)
    tex.CreateInput("st", Sdf.ValueTypeNames.Float2).ConnectToSource(st.ConnectableAPI(), "result")
    surface.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).ConnectToSource(
        tex.ConnectableAPI(), "rgb")


def textures():
    folder = OUT / "assets" / "textures"
    folder.mkdir(parents=True, exist_ok=True)
    # A crate: planks, a frame and an arrow that shows which way up the UVs are.
    img = Image.new("RGB", (256, 256), (201, 150, 92))
    d = ImageDraw.Draw(img)
    for i in range(4):
        d.rectangle([0, i * 64, 255, i * 64 + 61], fill=(201 - 9 * (i % 2), 150 - 9 * (i % 2), 92))
        d.line([0, i * 64 + 62, 255, i * 64 + 62], fill=(120, 82, 45), width=3)
    d.rectangle([0, 0, 255, 255], outline=(140, 96, 54), width=22)
    d.polygon([(128, 60), (176, 118), (144, 118), (144, 190), (112, 190), (112, 118), (80, 118)],
              fill=(94, 58, 30))
    img.save(folder / "crate.png", optimize=True)
    floor = Image.new("RGB", (128, 128), (118, 124, 133))
    d = ImageDraw.Draw(floor)
    d.rectangle([0, 0, 63, 63], fill=(104, 110, 119))
    d.rectangle([64, 64, 127, 127], fill=(104, 110, 119))
    floor.save(folder / "floor.png", optimize=True)


def crate():
    stage = new_stage("assets/crate.usda", "/Crate")
    root = stage.GetDefaultPrim()
    Usd.ModelAPI(root).SetKind(Kind.Tokens.component)
    root.SetDocumentation("A crate with a finish variant.")
    root.SetAssetInfoByKey("name", "crate")
    mesh = UsdGeom.Mesh.Define(stage, "/Crate/Box")
    h = 0.5
    mesh.CreatePointsAttr([(x, y, z) for y in (0, 1) for z in (h, -h) for x in (-h, h)])
    faces = [(0, 1, 5, 4), (1, 3, 7, 5), (3, 2, 6, 7), (2, 0, 4, 6), (4, 5, 7, 6), (2, 3, 1, 0)]
    mesh.CreateFaceVertexCountsAttr([4] * 6)
    mesh.CreateFaceVertexIndicesAttr([i for f in faces for i in f])
    mesh.CreateSubdivisionSchemeAttr("none")
    mesh.CreateExtentAttr([(-h, 0, -h), (h, 1, h)])
    UsdGeom.PrimvarsAPI(mesh).CreatePrimvar(
        "st", Sdf.ValueTypeNames.TexCoord2fArray, "faceVarying").Set(
        [(0, 0), (1, 0), (1, 1), (0, 1)] * 6)
    wood, surface = material(stage, "/Crate/Looks/Wood", roughness=0.75)
    textured(stage, "/Crate/Looks/Wood", surface, "./textures/crate.png")
    metal, _ = material(stage, "/Crate/Looks/Metal", diffuseColor=(0.55, 0.62, 0.7),
                        metallic=1.0, roughness=0.3)
    variants = root.GetVariantSets().AddVariantSet("finish")
    for name, mat in (("wood", wood), ("metal", metal)):
        variants.AddVariant(name)
        variants.SetVariantSelection(name)
        with variants.GetVariantEditContext():
            UsdShade.MaterialBindingAPI.Apply(mesh.GetPrim()).Bind(mat)
    variants.SetVariantSelection("wood")
    stage.Save()


def tentacle():
    """A tapered tube on a chain of four joints that sways."""
    stage = new_stage("assets/tentacle_geo.usda", "/Tentacle")
    skel_root = UsdSkel.Root.Define(stage, "/Tentacle/Rig")
    joints = ["base", "base/mid", "base/mid/upper", "base/mid/upper/tip"]
    bone, sides, rings = 0.6, 20, 25
    height = bone * len(joints)

    points, idx, weights, counts, faces, st = [], [], [], [], [], []
    for r in range(rings):
        v = r / (rings - 1)
        radius = 0.28 * (1 - 0.8 * v)
        at = min(v * len(joints), len(joints) - 1)
        lower = int(at)
        upper = min(lower + 1, len(joints) - 1)
        for s in range(sides):
            a = 2 * math.pi * s / sides
            points.append((radius * math.cos(a), v * height, radius * math.sin(a)))
            idx += [lower, upper]
            weights += [1 - (at - lower), at - lower]
    for r in range(rings - 1):
        for s in range(sides):
            n = (s + 1) % sides
            faces += [r * sides + s, (r + 1) * sides + s, (r + 1) * sides + n, r * sides + n]
            counts.append(4)
    faces += [(rings - 1) * sides + s for s in reversed(range(sides))]
    counts.append(sides)

    mesh = UsdGeom.Mesh.Define(stage, "/Tentacle/Rig/Skin")
    mesh.CreatePointsAttr(points)
    mesh.CreateFaceVertexCountsAttr(counts)
    mesh.CreateFaceVertexIndicesAttr(faces)
    mesh.CreateExtentAttr(UsdGeom.PointBased.ComputeExtent(Vt.Vec3fArray(points)))
    mat, _ = material(stage, "/Tentacle/Looks/Skin", diffuseColor=(0.16, 0.55, 0.5),
                      roughness=0.35, clearcoat=0.6)
    UsdShade.MaterialBindingAPI.Apply(mesh.GetPrim()).Bind(mat)

    skel = UsdSkel.Skeleton.Define(stage, "/Tentacle/Rig/Skeleton")
    skel.CreateJointsAttr(joints)
    skel.CreateBindTransformsAttr(
        [Gf.Matrix4d().SetTranslate((0, bone * i, 0)) for i in range(len(joints))])
    skel.CreateRestTransformsAttr(
        [Gf.Matrix4d().SetTranslate((0, bone if i else 0, 0)) for i in range(len(joints))])
    bind = UsdSkel.BindingAPI.Apply(mesh.GetPrim())
    bind.CreateSkeletonRel().SetTargets([skel.GetPath()])
    bind.CreateJointIndicesPrimvar(False, 2).Set(idx)
    bind.CreateJointWeightsPrimvar(False, 2).Set(weights)
    UsdSkel.BindingAPI.Apply(skel_root.GetPrim())
    stage.Save()

    # The animation lives in its own layer, as an over on top of the geometry.
    stage = new_stage("assets/tentacle.usda", "/Tentacle")
    stage.GetRootLayer().subLayerPaths = ["./tentacle_geo.usda"]
    stage.SetStartTimeCode(START)
    stage.SetEndTimeCode(END)
    anim = UsdSkel.Animation.Define(stage, "/Tentacle/Rig/Sway")
    anim.CreateJointsAttr(joints)
    anim.CreateTranslationsAttr([(0, bone if i else 0, 0) for i in range(len(joints))])
    anim.CreateScalesAttr([(1, 1, 1)] * len(joints))
    rotations = anim.CreateRotationsAttr()
    for t in range(START, END + 2, 4):
        phase = 2 * math.pi * (t - START) / (END + 1 - START)
        rotations.Set(Vt.QuatfArray([
            Gf.Quatf(Gf.Rotation((0, 0, 1), 24 * math.sin(phase - 0.7 * i)).GetQuat())
            for i in range(len(joints))]), t)
    UsdSkel.BindingAPI.Apply(stage.OverridePrim("/Tentacle/Rig/Skeleton")) \
        .CreateAnimationSourceRel().SetTargets([anim.GetPath()])
    stage.Save()


def layout():
    stage = new_stage("layers/layout.usda", "/World")
    floor = UsdGeom.Mesh.Define(stage, "/World/Floor")
    floor.CreatePointsAttr([(-3, 0, 3), (3, 0, 3), (3, 0, -3), (-3, 0, -3)])
    floor.CreateFaceVertexCountsAttr([4])
    floor.CreateFaceVertexIndicesAttr([0, 1, 2, 3])
    floor.CreateSubdivisionSchemeAttr("none")
    floor.CreateExtentAttr([(-3, 0, -3), (3, 0, 3)])
    UsdGeom.PrimvarsAPI(floor).CreatePrimvar(
        "st", Sdf.ValueTypeNames.TexCoord2fArray, "vertex").Set([(0, 0), (3, 0), (3, 3), (0, 3)])
    mat, surface = material(stage, "/World/Looks/Floor", roughness=0.6)
    textured(stage, "/World/Looks/Floor", surface, "../assets/textures/floor.png")
    UsdShade.MaterialBindingAPI.Apply(floor.GetPrim()).Bind(mat)

    for name, pos, turn, finish in (("CrateA", (-1.5, 0, -0.4), 18, None),
                                    ("CrateB", (-1.35, 1, -0.45), -12, "metal")):
        prim = stage.DefinePrim(f"/World/{name}", "Xform")
        prim.GetReferences().AddReference("../assets/crate.usda")
        xf = UsdGeom.XformCommonAPI(prim)
        xf.SetTranslate(pos)
        xf.SetRotate((0, turn, 0))
        if finish:
            prim.GetVariantSets().GetVariantSet("finish").SetVariantSelection(finish)
            xf.SetScale((0.6, 0.6, 0.6))
    prim = stage.DefinePrim("/World/Tentacle", "Xform")
    prim.GetPayloads().AddPayload("../assets/tentacle.usda")
    UsdGeom.XformCommonAPI(prim).SetTranslate((0.4, 0, 0))

    ring = UsdGeom.PointInstancer.Define(stage, "/World/Pebbles")
    pebble = UsdGeom.Sphere.Define(stage, "/World/Pebbles/Protos/Pebble")
    pebble.CreateRadiusAttr(0.09)
    pebble.CreateDisplayColorAttr([(0.85, 0.45, 0.3)])
    ring.CreatePrototypesRel().SetTargets([pebble.GetPath()])
    n = 24
    ring.CreateProtoIndicesAttr([0] * n)
    ring.CreatePositionsAttr([(0.4 + 0.9 * math.cos(2 * math.pi * i / n), 0.09,
                               0.9 * math.sin(2 * math.pi * i / n)) for i in range(n)])
    stage.Save()


def animation():
    stage = new_stage("layers/animation.usda")
    ball = UsdGeom.Sphere.Define(stage, "/World/Ball")
    ball.CreateRadiusAttr(0.3)
    ball.CreateDisplayColorAttr([(0.9, 0.72, 0.2)])
    move = UsdGeom.XformCommonAPI(ball)
    for t in range(START, END + 2, 2):
        phase = 2 * math.pi * (t - START) / (END + 1 - START)
        hop = abs(math.sin(2 * phase))
        move.SetTranslate((2, 0.3 + 1.1 * hop, 0.4 + 0.8 * math.sin(phase)), t)
    stage.Save()


def lighting():
    stage = new_stage("layers/lighting.usda")
    UsdGeom.Scope.Define(stage, "/World/Lights")
    sky = UsdLux.DomeLight.Define(stage, "/World/Lights/Sky")
    sky.CreateColorAttr((0.62, 0.74, 0.95))
    sky.CreateIntensityAttr(0.3)
    sun = UsdLux.DistantLight.Define(stage, "/World/Lights/Sun")
    sun.CreateIntensityAttr(38000)
    sun.CreateColorAttr((1, 0.93, 0.82))
    UsdGeom.XformCommonAPI(sun).SetRotate((-50, 35, 0))
    lamp = UsdLux.SphereLight.Define(stage, "/World/Lights/Lamp")
    lamp.CreateRadiusAttr(0.12)
    lamp.CreateIntensityAttr(60)
    lamp.CreateColorAttr((1, 0.55, 0.3))
    UsdGeom.XformCommonAPI(lamp).SetTranslate((-0.4, 1.5, 1.2))
    stage.Save()


def scene():
    stage = new_stage("scene.usda", "/World")
    stage.GetRootLayer().subLayerPaths = [
        "./layers/lighting.usda", "./layers/animation.usda", "./layers/layout.usda"]
    stage.GetRootLayer().documentation = "The WebUSD sample scene."
    stage.SetStartTimeCode(START)
    stage.SetEndTimeCode(END)
    stage.SetTimeCodesPerSecond(24)
    stage.SetFramesPerSecond(24)
    Usd.ModelAPI(stage.GetDefaultPrim()).SetKind(Kind.Tokens.assembly)
    cam = UsdGeom.Camera.Define(stage, "/World/Cameras/Main")
    cam.CreateFocalLengthAttr(35)
    cam.CreateClippingRangeAttr((0.1, 1000))
    eye, target = Gf.Vec3d(3.6, 2.6, 5.4), Gf.Vec3d(0.2, 0.9, 0)
    UsdGeom.Xformable(cam).AddTransformOp().Set(
        Gf.Matrix4d().SetLookAt(eye, target, (0, 1, 0)).GetInverse())
    # A stronger opinion than the one in the animation layer.
    UsdGeom.Gprim(stage.OverridePrim("/World/Ball")).CreateDisplayColorAttr([(0.86, 0.3, 0.42)])
    stage.Save()


for step in (textures, crate, tentacle, layout, animation, lighting, scene):
    step()
print("\n".join(sorted(p.relative_to(OUT).as_posix() for p in OUT.rglob("*") if p.is_file())))
