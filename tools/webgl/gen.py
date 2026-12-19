# Generates the simple WebGL bindings: src/webgl_gen.inc and the "generated" part of src/dom/16-webgl.js.
import json, os, re

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))  # YurbaHTML-JS

# owner: 1 = both contexts, 2 = WebGL 2 only, or an extension name (the method goes on its object)
# a method: 'jsName(Type name, ...) -> ret = glName [draw]'; types: GLenum GLbitfield GLint GLuint GLsizei GLfloat
# GLclampf GLboolean GLintptr GLsizeiptr, WebGLX / WebGLX? (an object, ? = null allowed), WebGLUniformLocation?;
# ret: void GLenum GLint GLuint GLboolean. 'draw': it can draw into the drawing buffer.
SPEC = {
# the calls the hand-written methods make (not methods themselves): their op numbers only
'raw': '''
bindBuffer(GLenum target, GLuint buffer) = glBindBuffer
bindTexture(GLenum target, GLuint texture) = glBindTexture
useProgram(GLuint program) = glUseProgram
pixelStorei(GLenum pname, GLint param) = glPixelStorei
deleteProgram(GLuint program) = glDeleteProgram
deleteShader(GLuint shader) = glDeleteShader
''',
1: '''
activeTexture(GLenum texture) = glActiveTexture
attachShader(WebGLProgram program, WebGLShader shader) = glAttachShader
bindRenderbuffer(GLenum target, WebGLRenderbuffer? renderbuffer) = glBindRenderbuffer
blendColor(GLclampf red, GLclampf green, GLclampf blue, GLclampf alpha) = glBlendColor
blendEquation(GLenum mode) = glBlendEquation
blendEquationSeparate(GLenum modeRGB, GLenum modeAlpha) = glBlendEquationSeparate
blendFunc(GLenum sfactor, GLenum dfactor) = glBlendFunc
blendFuncSeparate(GLenum srcRGB, GLenum dstRGB, GLenum srcAlpha, GLenum dstAlpha) = glBlendFuncSeparate
checkFramebufferStatus(GLenum target) -> GLenum = glCheckFramebufferStatus
clear(GLbitfield mask) = glClear draw
clearColor(GLclampf red, GLclampf green, GLclampf blue, GLclampf alpha) = glClearColor
clearDepth(GLclampf depth) = glClearDepthf
clearStencil(GLint s) = glClearStencil
colorMask(GLboolean red, GLboolean green, GLboolean blue, GLboolean alpha) = glColorMask
compileShader(WebGLShader shader) = glCompileShader
copyTexImage2D(GLenum target, GLint level, GLenum internalformat, GLint x, GLint y, GLsizei width, GLsizei height, GLint border) = glCopyTexImage2D
copyTexSubImage2D(GLenum target, GLint level, GLint xoffset, GLint yoffset, GLint x, GLint y, GLsizei width, GLsizei height) = glCopyTexSubImage2D
cullFace(GLenum mode) = glCullFace
depthFunc(GLenum func) = glDepthFunc
depthMask(GLboolean flag) = glDepthMask
depthRange(GLclampf zNear, GLclampf zFar) = glDepthRangef
detachShader(WebGLProgram program, WebGLShader shader) = glDetachShader
disable(GLenum cap) = glDisable
disableVertexAttribArray(GLuint index) = glDisableVertexAttribArray
drawArrays(GLenum mode, GLint first, GLsizei count) = glDrawArrays draw
drawElements(GLenum mode, GLsizei count, GLenum type, GLintptr offset) = glDrawElements draw
enable(GLenum cap) = glEnable
enableVertexAttribArray(GLuint index) = glEnableVertexAttribArray
finish() = glFinish
flush() = glFlush
framebufferRenderbuffer(GLenum target, GLenum attachment, GLenum renderbuffertarget, WebGLRenderbuffer? renderbuffer) = glFramebufferRenderbuffer
framebufferTexture2D(GLenum target, GLenum attachment, GLenum textarget, WebGLTexture? texture, GLint level) = glFramebufferTexture2D
frontFace(GLenum mode) = glFrontFace
generateMipmap(GLenum target) = glGenerateMipmap
hint(GLenum target, GLenum mode) = glHint
isEnabled(GLenum cap) -> GLboolean = glIsEnabled
lineWidth(GLfloat width) = glLineWidth
linkProgram(WebGLProgram program) = glLinkProgram
polygonOffset(GLfloat factor, GLfloat units) = glPolygonOffset
renderbufferStorage(GLenum target, GLenum internalformat, GLsizei width, GLsizei height) = glRenderbufferStorage
sampleCoverage(GLclampf value, GLboolean invert) = glSampleCoverage
scissor(GLint x, GLint y, GLsizei width, GLsizei height) = glScissor
stencilFunc(GLenum func, GLint ref, GLuint mask) = glStencilFunc
stencilFuncSeparate(GLenum face, GLenum func, GLint ref, GLuint mask) = glStencilFuncSeparate
stencilMask(GLuint mask) = glStencilMask
stencilMaskSeparate(GLenum face, GLuint mask) = glStencilMaskSeparate
stencilOp(GLenum fail, GLenum zfail, GLenum zpass) = glStencilOp
stencilOpSeparate(GLenum face, GLenum fail, GLenum zfail, GLenum zpass) = glStencilOpSeparate
texParameterf(GLenum target, GLenum pname, GLfloat param) = glTexParameterf
texParameteri(GLenum target, GLenum pname, GLint param) = glTexParameteri
uniform1f(WebGLUniformLocation? location, GLfloat x) = glUniform1f
uniform2f(WebGLUniformLocation? location, GLfloat x, GLfloat y) = glUniform2f
uniform3f(WebGLUniformLocation? location, GLfloat x, GLfloat y, GLfloat z) = glUniform3f
uniform4f(WebGLUniformLocation? location, GLfloat x, GLfloat y, GLfloat z, GLfloat w) = glUniform4f
uniform1i(WebGLUniformLocation? location, GLint x) = glUniform1i
uniform2i(WebGLUniformLocation? location, GLint x, GLint y) = glUniform2i
uniform3i(WebGLUniformLocation? location, GLint x, GLint y, GLint z) = glUniform3i
uniform4i(WebGLUniformLocation? location, GLint x, GLint y, GLint z, GLint w) = glUniform4i
validateProgram(WebGLProgram program) = glValidateProgram
vertexAttrib1f(GLuint index, GLfloat x) = glVertexAttrib1f
vertexAttrib2f(GLuint index, GLfloat x, GLfloat y) = glVertexAttrib2f
vertexAttrib3f(GLuint index, GLfloat x, GLfloat y, GLfloat z) = glVertexAttrib3f
vertexAttrib4f(GLuint index, GLfloat x, GLfloat y, GLfloat z, GLfloat w) = glVertexAttrib4f
vertexAttribPointer(GLuint index, GLint size, GLenum type, GLboolean normalized, GLsizei stride, GLintptr offset) = glVertexAttribPointer
viewport(GLint x, GLint y, GLsizei width, GLsizei height) = glViewport
''',
2: '''
beginQuery(GLenum target, WebGLQuery query) = glBeginQuery
beginTransformFeedback(GLenum primitiveMode) = glBeginTransformFeedback
bindBufferBase(GLenum target, GLuint index, WebGLBuffer? buffer) = glBindBufferBase
bindBufferRange(GLenum target, GLuint index, WebGLBuffer? buffer, GLintptr offset, GLsizeiptr size) = glBindBufferRange
bindSampler(GLuint unit, WebGLSampler? sampler) = glBindSampler
bindTransformFeedback(GLenum target, WebGLTransformFeedback? tf) = glBindTransformFeedback
bindVertexArray(WebGLVertexArrayObject? array) = glBindVertexArray
blitFramebuffer(GLint srcX0, GLint srcY0, GLint srcX1, GLint srcY1, GLint dstX0, GLint dstY0, GLint dstX1, GLint dstY1, GLbitfield mask, GLenum filter) = glBlitFramebuffer draw
clearBufferfi(GLenum buffer, GLint drawbuffer, GLfloat depth, GLint stencil) = glClearBufferfi draw
copyBufferSubData(GLenum readTarget, GLenum writeTarget, GLintptr readOffset, GLintptr writeOffset, GLsizeiptr size) = glCopyBufferSubData
copyTexSubImage3D(GLenum target, GLint level, GLint xoffset, GLint yoffset, GLint zoffset, GLint x, GLint y, GLsizei width, GLsizei height) = glCopyTexSubImage3D
drawArraysInstanced(GLenum mode, GLint first, GLsizei count, GLsizei instanceCount) = glDrawArraysInstanced draw
drawElementsInstanced(GLenum mode, GLsizei count, GLenum type, GLintptr offset, GLsizei instanceCount) = glDrawElementsInstanced draw
drawRangeElements(GLenum mode, GLuint start, GLuint end, GLsizei count, GLenum type, GLintptr offset) = glDrawRangeElements draw
endQuery(GLenum target) = glEndQuery
endTransformFeedback() = glEndTransformFeedback
framebufferTextureLayer(GLenum target, GLenum attachment, WebGLTexture? texture, GLint level, GLint layer) = glFramebufferTextureLayer
pauseTransformFeedback() = glPauseTransformFeedback
readBuffer(GLenum src) = glReadBuffer
renderbufferStorageMultisample(GLenum target, GLsizei samples, GLenum internalformat, GLsizei width, GLsizei height) = glRenderbufferStorageMultisample
resumeTransformFeedback() = glResumeTransformFeedback
samplerParameterf(WebGLSampler sampler, GLenum pname, GLfloat param) = glSamplerParameterf
samplerParameteri(WebGLSampler sampler, GLenum pname, GLint param) = glSamplerParameteri
texStorage2D(GLenum target, GLsizei levels, GLenum internalformat, GLsizei width, GLsizei height) = glTexStorage2D
texStorage3D(GLenum target, GLsizei levels, GLenum internalformat, GLsizei width, GLsizei height, GLsizei depth) = glTexStorage3D
uniform1ui(WebGLUniformLocation? location, GLuint v0) = glUniform1ui
uniform2ui(WebGLUniformLocation? location, GLuint v0, GLuint v1) = glUniform2ui
uniform3ui(WebGLUniformLocation? location, GLuint v0, GLuint v1, GLuint v2) = glUniform3ui
uniform4ui(WebGLUniformLocation? location, GLuint v0, GLuint v1, GLuint v2, GLuint v3) = glUniform4ui
uniformBlockBinding(WebGLProgram program, GLuint uniformBlockIndex, GLuint uniformBlockBinding) = glUniformBlockBinding
vertexAttribDivisor(GLuint index, GLuint divisor) = glVertexAttribDivisor
vertexAttribI4i(GLuint index, GLint x, GLint y, GLint z, GLint w) = glVertexAttribI4i
vertexAttribI4ui(GLuint index, GLuint x, GLuint y, GLuint z, GLuint w) = glVertexAttribI4ui
vertexAttribIPointer(GLuint index, GLint size, GLenum type, GLsizei stride, GLintptr offset) = glVertexAttribIPointer
''',
'ANGLE_instanced_arrays': '''
drawArraysInstancedANGLE(GLenum mode, GLint first, GLsizei count, GLsizei primcount) = glDrawArraysInstancedANGLE draw
drawElementsInstancedANGLE(GLenum mode, GLsizei count, GLenum type, GLintptr offset, GLsizei primcount) = glDrawElementsInstancedANGLE draw
vertexAttribDivisorANGLE(GLuint index, GLuint divisor) = glVertexAttribDivisorANGLE
''',
'OES_vertex_array_object': '''
bindVertexArrayOES(WebGLVertexArrayObjectOES? arrayObject) = glBindVertexArrayOES
''',
'EXT_clip_control': '''
clipControlEXT(GLenum origin, GLenum depth) = glClipControlEXT
''',
'EXT_polygon_offset_clamp': '''
polygonOffsetClampEXT(GLfloat factor, GLfloat units, GLfloat clamp) = glPolygonOffsetClampEXT
''',
'WEBGL_polygon_mode': '''
polygonModeWEBGL(GLenum face, GLenum mode) = glPolygonModeANGLE
''',
'OES_draw_buffers_indexed': '''
enableiOES(GLenum target, GLuint index) = glEnableiOES
disableiOES(GLenum target, GLuint index) = glDisableiOES
blendEquationiOES(GLuint buf, GLenum mode) = glBlendEquationiOES
blendEquationSeparateiOES(GLuint buf, GLenum modeRGB, GLenum modeAlpha) = glBlendEquationSeparateiOES
blendFunciOES(GLuint buf, GLenum src, GLenum dst) = glBlendFunciOES
blendFuncSeparateiOES(GLuint buf, GLenum srcRGB, GLenum dstRGB, GLenum srcAlpha, GLenum dstAlpha) = glBlendFuncSeparateiOES
colorMaskiOES(GLuint buf, GLboolean r, GLboolean g, GLboolean b, GLboolean a) = glColorMaskiOES
''',
}

# the objects: create (gen), delete, is; for WebGL 2 only (2) or an extension
OBJECTS = [
    # (JS type, create name, gen function or 'create', delete function, is function, owner)
    ('WebGLBuffer', 'Buffer', 'glGenBuffers', 'glDeleteBuffers', 'glIsBuffer', 1),
    ('WebGLFramebuffer', 'Framebuffer', 'glGenFramebuffers', 'glDeleteFramebuffers', 'glIsFramebuffer', 1),
    ('WebGLRenderbuffer', 'Renderbuffer', 'glGenRenderbuffers', 'glDeleteRenderbuffers', 'glIsRenderbuffer', 1),
    ('WebGLTexture', 'Texture', 'glGenTextures', 'glDeleteTextures', 'glIsTexture', 1),
    ('WebGLQuery', 'Query', 'glGenQueries', 'glDeleteQueries', 'glIsQuery', 2),
    ('WebGLSampler', 'Sampler', 'glGenSamplers', 'glDeleteSamplers', 'glIsSampler', 2),
    ('WebGLTransformFeedback', 'TransformFeedback', 'glGenTransformFeedbacks', 'glDeleteTransformFeedbacks', 'glIsTransformFeedback', 2),
    ('WebGLVertexArrayObject', 'VertexArray', 'glGenVertexArrays', 'glDeleteVertexArrays', 'glIsVertexArray', 2),
    ('WebGLVertexArrayObjectOES', 'VertexArrayOES', 'glGenVertexArraysOES', 'glDeleteVertexArraysOES', 'glIsVertexArrayOES', 'OES_vertex_array_object'),
]

# the GL functions the hand-written natives call (their indexes are generated too)
EXTRA = ['glCreateProgram', 'glCreateShader', 'glDeleteProgram', 'glDeleteShader', 'glIsProgram', 'glIsShader', 'glBindBuffer',
         'glBindFramebuffer', 'glBindTexture', 'glUseProgram', 'glShaderSource', 'glGetShaderiv', 'glGetProgramiv',
         'glGetShaderInfoLog', 'glGetProgramInfoLog', 'glGetAttribLocation', 'glGetUniformLocation', 'glBindAttribLocation',
         'glGetActiveAttrib', 'glGetActiveUniform', 'glGetIntegerv', 'glGetFloatv', 'glGetBooleanv', 'glGetString',
         'glGetInteger64v', 'glGetIntegeri_v', 'glGetInteger64i_v', 'glGetBufferParameteriv', 'glGetRenderbufferParameteriv',
         'glGetFramebufferAttachmentParameteriv', 'glGetTexParameteriv', 'glGetTexParameterfv', 'glGetVertexAttribiv',
         'glGetVertexAttribfv', 'glGetVertexAttribIiv', 'glGetVertexAttribIuiv', 'glGetVertexAttribPointerv', 'glGetUniformfv',
         'glGetUniformiv', 'glGetUniformuiv', 'glGetShaderPrecisionFormat', 'glGetAttachedShaders', 'glBufferData',
         'glBufferSubData', 'glTexImage2D', 'glTexSubImage2D', 'glTexImage3D', 'glTexSubImage3D', 'glCompressedTexImage2D',
         'glCompressedTexSubImage2D', 'glCompressedTexImage3D', 'glCompressedTexSubImage3D', 'glReadPixels', 'glPixelStorei',
         'glUniform1fv', 'glUniform2fv', 'glUniform3fv', 'glUniform4fv', 'glUniform1iv', 'glUniform2iv', 'glUniform3iv',
         'glUniform4iv', 'glUniform1uiv', 'glUniform2uiv', 'glUniform3uiv', 'glUniform4uiv', 'glUniformMatrix2fv',
         'glUniformMatrix3fv', 'glUniformMatrix4fv', 'glUniformMatrix2x3fv', 'glUniformMatrix3x2fv', 'glUniformMatrix2x4fv',
         'glUniformMatrix4x2fv', 'glUniformMatrix3x4fv', 'glUniformMatrix4x3fv', 'glDrawBuffers', 'glDrawBuffersEXT',
         'glInvalidateFramebuffer', 'glInvalidateSubFramebuffer', 'glClearBufferfv', 'glClearBufferiv', 'glClearBufferuiv',
         'glTransformFeedbackVaryings', 'glGetTransformFeedbackVarying', 'glGetFragDataLocation', 'glGetUniformBlockIndex',
         'glGetActiveUniformBlockiv', 'glGetActiveUniformBlockName', 'glGetActiveUniformsiv', 'glGetUniformIndices',
         'glGetInternalformativ', 'glGetQueryiv', 'glGetQueryObjectuiv', 'glGetSamplerParameteriv', 'glGetSamplerParameterfv',
         'glFenceSync', 'glClientWaitSync', 'glWaitSync', 'glDeleteSync', 'glIsSync', 'glGetSynciv', 'glMapBufferRange',
         'glUnmapBuffer', 'glGetTranslatedShaderSourceANGLE', 'glMultiDrawArraysANGLE', 'glMultiDrawArraysInstancedANGLE',
         'glMultiDrawElementsANGLE', 'glMultiDrawElementsInstancedANGLE', 'glGetError', 'glReadPixelsRobustANGLE',
         'glTexImage2DRobustANGLE', 'glTexSubImage2DRobustANGLE', 'glTexImage3DRobustANGLE', 'glTexSubImage3DRobustANGLE',
         'glCompressedTexImage2DRobustANGLE', 'glCompressedTexSubImage2DRobustANGLE', 'glCompressedTexImage3DRobustANGLE',
         'glCompressedTexSubImage3DRobustANGLE', 'glGetIntegervRobustANGLE', 'glQueryCounterEXT', 'glGetQueryObjectui64vEXT',
         'glGetQueryObjectivEXT', 'glBeginQueryEXT', 'glEndQueryEXT', 'glGenQueriesEXT', 'glDeleteQueriesEXT', 'glIsQueryEXT',
         'glFramebufferTextureMultiviewOVR']

C_TYPES = {'GLenum': ('e', 'uint32_t'), 'GLbitfield': ('e', 'uint32_t'), 'GLint': ('i', 'int32_t'), 'GLuint': ('u', 'uint32_t'),
           'GLsizei': ('i', 'int32_t'), 'GLfloat': ('f', 'float'), 'GLclampf': ('f', 'float'), 'GLboolean': ('b', 'unsigned char'),
           'GLintptr': ('p', 'intptr_t'), 'GLsizeiptr': ('p', 'intptr_t')}


def parse(spec):
    out = []
    for line in spec.strip().splitlines():
        line = line.strip()
        if not line: continue
        m = re.match(r'(\w+)\((.*?)\)\s*(?:->\s*(\w+))?\s*=\s*(\w+)(\s+draw)?$', line)
        assert m, line
        name, params, ret, gl, draw = m.groups()
        ps = []
        for p in [x.strip() for x in params.split(',') if x.strip()]:
            t, n = p.rsplit(' ', 1)
            ps.append((t, n))
        out.append({'name': name, 'params': ps, 'ret': ret or 'void', 'gl': gl, 'draw': bool(draw)})
    return out


def main():
    funcs = []  # (owner, spec)
    for owner, spec in SPEC.items():
        for f in parse(spec):
            funcs.append((owner, f))
    names = []
    def index_of(gl):
        if gl not in names: names.append(gl)
        return names.index(gl)
    ops = []
    for owner, f in funcs:
        f['fn'] = index_of(f['gl'])
        f['op'] = len(ops)
        ops.append(f)
    for o in OBJECTS:
        for g in o[2:5]: index_of(g)
    for g in EXTRA: index_of(g)

    c = ['// generated by tools/webgl/gen.py, do not edit', '#ifdef YURBA_HTML_JS_WEBGL_NAMES',
         'static const char* const k_gl_names[] = {']
    for i in range(0, len(names), 6):
        c.append('    ' + ' '.join('"%s",' % n for n in names[i:i + 6]))
    c.append('};')
    c.append('#else')
    for i, n in enumerate(names):
        c.append('#define GLI_%s %d' % (n[2:], i))
    c.append('// gl(ctx, op, args...): simple calls. Sets draws when the call can draw into the drawing buffer (see n_gl).')
    c.append('static value webgl_dispatch(const args& in, void* const* T, int op, bool& draws)')
    c.append('{')
    c.append('    auto E = [&](int k) { double d = 0; if(in.argc > k + 2) in.cx.to_number(d, in[k + 2]); return (uint32_t) (int64_t) d; };')
    c.append('    auto I = [&](int k) { int32_t v = 0; if(in.argc > k + 2) in.cx.to_int32(v, in[k + 2]); return v; };')
    c.append('    auto F = [&](int k) { double d = 0; if(in.argc > k + 2) in.cx.to_number(d, in[k + 2]); return (float) d; };')
    c.append('    auto B = [&](int k) { return (unsigned char) (in.argc > k + 2 && in.cx.to_bool(in[k + 2]) ? 1 : 0); };')
    c.append('    auto P = [&](int k) { double d = 0; if(in.argc > k + 2) in.cx.to_number(d, in[k + 2]); return (intptr_t) (int64_t) d; };')
    c.append('    draws = false;')
    c.append('    switch(op)')
    c.append('    {')
    for f in ops:
        ctypes, cargs = [], []
        for k, (t, n) in enumerate(f['params']):
            if t.startswith('WebGLUniformLocation'):
                ctypes.append('int32_t'); cargs.append('I(%d)' % k)
            elif t.startswith('WebGL'):
                ctypes.append('uint32_t'); cargs.append('E(%d)' % k)
            else:
                code, ct = C_TYPES[t]
                ctypes.append(ct)
                cargs.append({'e': 'E', 'u': 'E', 'i': 'I', 'f': 'F', 'b': 'B', 'p': 'P'}[code] + '(%d)' % k)
        # (an offset into a buffer is a pointer for GL)
        if f['gl'] in ('glDrawElements', 'glVertexAttribPointer', 'glDrawElementsInstanced', 'glDrawRangeElements',
                       'glVertexAttribIPointer', 'glDrawElementsInstancedANGLE'):
            for k, (t, n) in enumerate(f['params']):
                if n == 'offset':
                    ctypes[k] = 'const void*'
                    cargs[k] = '(const void*) P(%d)' % k
        rt = {'void': 'void', 'GLenum': 'uint32_t', 'GLuint': 'uint32_t', 'GLint': 'int32_t', 'GLboolean': 'unsigned char'}[f['ret']]
        sig = '%s(WINAPI*)(%s)' % (rt, ', '.join(ctypes))
        call = 'reinterpret_cast<%s>(T[%d])(%s)' % (sig, f['fn'], ', '.join(cargs))
        c.append('    case %d: // %s' % (f['op'], f['name']))
        c.append('        if(!T[%d]) return value();' % f['fn'])
        if f['draw']: c.append('        draws = true;')
        if f['ret'] == 'void':
            c.append('        %s;' % call)
            c.append('        return value();')
        elif f['ret'] == 'GLboolean':
            c.append('        return value::boolean(%s != 0);' % call)
        elif f['ret'] == 'GLint':
            c.append('        return in.cx.int32(%s);' % call)
        else:
            c.append('        return in.cx.num((double) %s);' % call)
    c.append('    }')
    c.append('    return value();')
    c.append('}')
    c.append('#endif')
    open(os.path.join(ROOT, 'src', 'webgl_gen.inc'), 'w', newline='\n').write('\n'.join(c) + '\n')

    j = ['  // generated by tools/webgl/gen.py from its SPEC: the simple methods (numbers and objects)']
    j.append('  const SIMPLE = {')
    for owner in SPEC:
        key = owner if isinstance(owner, str) else ('both' if owner == 1 else 'gl2')
        j.append('    %s: [' % (repr(key) if isinstance(owner, str) else key))
        for f in [g for o, g in funcs if o == owner]:
            # the kinds of the arguments: n number, b boolean, o:Type an object, O:Type a non-null object, l a location
            kinds = []
            for t, n in f['params']:
                if t.startswith('WebGLUniformLocation'): kinds.append('l')
                elif t.startswith('WebGL'): kinds.append(('o:' if t.endswith('?') else 'O:') + t.rstrip('?'))
                elif t == 'GLboolean': kinds.append('b')
                else: kinds.append('n')
            j.append('      [%s, %d, %s, %s],' % (repr(f['name']), f['op'], repr(kinds), 'true' if f['ret'] != 'void' else 'false'))
        j.append('    ],')
    j.append('  };')
    j.append('  // the objects: [type, the name in create/delete/is, gen, delete, is (indexes of the GL functions), owner]')
    j.append('  const OBJECTS = [')
    for o in OBJECTS:
        owner = repr(o[5]) if isinstance(o[5], str) else str(o[5])
        j.append('    [%s, %s, %d, %d, %d, %s],' % (repr(o[0]), repr(o[1]), names.index(o[2]), names.index(o[3]), names.index(o[4]), owner))
    j.append('  ];')
    j.append('  const GLI = {%s};' % ', '.join('%s: %d' % (n[2:], i) for i, n in enumerate(names)))
    # the constants and the types of getParameter, from webgl-api.json
    api = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'webgl-api.json'), encoding='utf-8'))
    c1 = api['gl1']['consts']
    c2 = {k: v for k, v in api['gl2']['consts'].items() if k not in c1}
    j.append('  const CONST1 = {%s};' % ', '.join('%s: %d' % kv for kv in c1.items()))
    j.append('  const CONST2 = {%s};' % ', '.join('%s: %d' % kv for kv in c2.items()))
    j.append('  const EXT_CONSTS = {')
    for name, e in sorted(api['exts'].items()):
        if e['consts']: j.append('    %s: {%s},' % (name, ', '.join('%s: %d' % kv for kv in e['consts'].items())))
    j.append('  };')
    FLOATS = {'LINE_WIDTH', 'DEPTH_CLEAR_VALUE', 'POLYGON_OFFSET_UNITS', 'POLYGON_OFFSET_FACTOR', 'SAMPLE_COVERAGE_VALUE', 'MAX_TEXTURE_LOD_BIAS'}
    INT64 = {'MAX_ELEMENT_INDEX', 'MAX_SERVER_WAIT_TIMEOUT', 'MAX_UNIFORM_BLOCK_SIZE', 'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS',
             'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS'}
    OBJ = {'ARRAY_BUFFER_BINDING': 'WebGLBuffer', 'ELEMENT_ARRAY_BUFFER_BINDING': 'WebGLBuffer', 'TEXTURE_BINDING_2D': 'WebGLTexture',
           'TEXTURE_BINDING_CUBE_MAP': 'WebGLTexture', 'TEXTURE_BINDING_3D': 'WebGLTexture', 'TEXTURE_BINDING_2D_ARRAY': 'WebGLTexture',
           'CURRENT_PROGRAM': 'WebGLProgram', 'FRAMEBUFFER_BINDING': 'WebGLFramebuffer', 'DRAW_FRAMEBUFFER_BINDING': 'WebGLFramebuffer',
           'READ_FRAMEBUFFER_BINDING': 'WebGLFramebuffer', 'RENDERBUFFER_BINDING': 'WebGLRenderbuffer', 'PIXEL_PACK_BUFFER_BINDING': 'WebGLBuffer',
           'PIXEL_UNPACK_BUFFER_BINDING': 'WebGLBuffer', 'TRANSFORM_FEEDBACK_BUFFER_BINDING': 'WebGLBuffer', 'COPY_READ_BUFFER': 'WebGLBuffer',
           'COPY_WRITE_BUFFER': 'WebGLBuffer', 'COPY_READ_BUFFER_BINDING': 'WebGLBuffer', 'COPY_WRITE_BUFFER_BINDING': 'WebGLBuffer',
           'UNIFORM_BUFFER_BINDING': 'WebGLBuffer', 'VERTEX_ARRAY_BINDING': 'WebGLVertexArrayObject', 'SAMPLER_BINDING': 'WebGLSampler',
           'TRANSFORM_FEEDBACK_BINDING': 'WebGLTransformFeedback'}
    def kind(name, t):
        if name in OBJ: return 'o:' + OBJ[name]
        if t == 'boolean': return 'b'
        if t == 'string': return 's'
        if t == 'number':
            if name in FLOATS: return 'f'
            if name in INT64: return 'L'
            if 'WRITEMASK' in name or 'VALUE_MASK' in name: return 'u'
            return 'i'
        m = re.match(r'(\w+):(\d+)', t)
        if m:
            return {'Float32Array': 'F', 'Int32Array': 'I', 'Uint32Array': 'U', 'Array': 'B'}[m.group(1)] + ('*' if m.group(1) == 'Uint32Array' else m.group(2))
        return 'i'
    params = {}
    for gen, key in ((1, 'params1'), (2, 'params2')):
        for name, t in api[key].items():
            v = api['gl2']['consts'].get(name, c1.get(name))
            if v is None or v in params: continue
            params[v] = (kind(name, t), gen)
    j.append('  // getParameter: the kind of each name (b bool, i int, u unsigned, f float, L int64, s string, Fn/In/Bn arrays,')
    j.append('  // U* a Uint32Array, o:Type an object) and the version that has it')
    j.append('  const PARAMS = {%s};' % ', '.join('%d: [%s, %d]' % (v, repr(k), g) for v, (k, g) in sorted(params.items())))
    path = os.path.join(ROOT, 'src', 'dom', '16-webgl.js')
    text = open(path, encoding='utf-8').read() if os.path.exists(path) else ''
    a, b = '  // <generated>\n', '  // </generated>\n'
    if a in text and b in text:
        text = text[:text.index(a) + len(a)] + '\n'.join(j) + '\n' + text[text.index(b):]
        open(path, 'w', encoding='utf-8', newline='\n').write(text)
    else:
        print('16-webgl.js has no markers: the JS part is printed')
        print('\n'.join(j))
    print('ops', len(ops), 'functions', len(names))


main()
