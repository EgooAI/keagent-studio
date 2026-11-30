export const vertexShader = `#version 300 es
out vec2 screen;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.0-1.0;
  screen=p; gl_Position=vec4(p,0,1);
}`;
export const fragmentShader = `#version 300 es
precision highp float;
in vec2 screen;
out vec4 color;
uniform samplerCube cube;
uniform sampler2D panorama;
uniform bool isCube;
uniform vec2 angles;
uniform vec2 lens;
void main(){
  vec3 v=vec3(screen*lens,1);
  float y=angles.x, p=angles.y;
  v.yz=mat2(cos(p),-sin(p),sin(p),cos(p))*v.yz;
  v.xz=mat2(cos(y),-sin(y),sin(y),cos(y))*v.xz;
  v=normalize(v);
  if(isCube) color=texture(cube,v);
  else color=texture(panorama,vec2(0.5+atan(v.x,v.z)/6.28318530718,0.5-asin(v.y)/3.14159265359));
}`;
