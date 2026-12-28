// The modules of Python that are part of the core. This takes the place of the
// list that comes with libpython, which would also bring in sqlite and others.
#include <Python.h>

#define INIT(name) extern PyObject* PyInit_##name(void);
#define ENTRY(name) {#name, PyInit_##name},
#define MODULES(DO) \
    DO(_abc) DO(_ast) DO(_bisect) DO(_blake2) DO(_codecs) DO(_collections) DO(_contextvars) DO(_csv) \
    DO(_datetime) DO(_decimal) DO(_functools) DO(_heapq) DO(_hmac) DO(_imp) DO(_io) DO(_json) DO(_locale) \
    DO(_md5) DO(_opcode) DO(_operator) DO(_pickle) DO(_queue) DO(_random) DO(_sha1) DO(_sha2) DO(_sha3) \
    DO(_signal) DO(_sre) DO(_stat) DO(_statistics) DO(_string) DO(_struct) DO(_suggestions) \
    DO(_symtable) DO(_sysconfig) DO(_thread) DO(_tokenize) DO(_tracemalloc) DO(_types) DO(_typing) \
    DO(_weakref) DO(array) DO(atexit) DO(binascii) DO(cmath) DO(errno) DO(faulthandler) DO(gc) \
    DO(itertools) DO(math) DO(mmap) DO(posix) DO(select) DO(time) DO(zlib)
MODULES(INIT)
extern PyObject* PyMarshal_Init(void);
extern PyObject* _PyWarnings_Init(void);

struct _inittab _PyImport_Inittab[] = {
    MODULES(ENTRY)
    {"_warnings", _PyWarnings_Init},
    {"marshal", PyMarshal_Init},
    {"builtins", NULL},
    {"sys", NULL},
    {0, 0},
};

// Pyodide's build of Python knows JavaScript's null as a value of its own, which its
// JSON module compares with. There is none here, so nothing is ever equal to it.
PyObject* py_jsnull = NULL;
