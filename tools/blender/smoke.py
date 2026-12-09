import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=2)
o=bpy.context.object; o.name='body'
m=o.modifiers.new('s','SUBSURF'); m.levels=3; m.render_levels=3
mat=bpy.data.materials.new('paint'); mat.use_nodes=True
b=mat.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value=(0.6,0.02,0.02,1); b.inputs['Metallic'].default_value=0.8; b.inputs['Coat Weight'].default_value=1.0
o.data.materials.append(mat)
bpy.ops.mesh.primitive_cylinder_add(radius=0.3,depth=0.2,location=(1.2,0,-0.8)); bpy.context.object.name='wheel_FR'
bpy.ops.export_scene.gltf(filepath='/tmp/smoke.glb',export_apply=True,export_format='GLB')
print('OK')
