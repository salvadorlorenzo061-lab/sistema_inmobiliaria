const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const app = express();
const { auditRequestMiddleware } = require('./auditingMiddleware');
const ensurePerformanceIndexes = require('./ensurePerformanceIndexes');
const ensureSchema = require('./ensureSchema');

process.on('uncaughtException', (error) => {
    console.error('Excepcion no controlada en servidor:', error);
});

process.on('unhandledRejection', (reason) => {
    console.error('Promesa rechazada sin manejo en servidor:', reason);
});

// 1. Mover CORS arriba para que proteja/permita todas las rutas y formatos de datos
app.use(cors());

// Iniciar el programador de tareas automáticas (Cron Jobs)
require('./notificaciones');

// Aceptar datos pesados como fotos en Base64 (hasta 50 Megabytes)
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Auditoría automática global para acciones mutables (POST/PUT/PATCH/DELETE).
app.use(auditRequestMiddleware);

// Importar los enrutadores modulares existentes (CORREGIDO Tipos_ContratosRouter con 'C' mayúscula)
const tipos_contratosRouter = require('./router/Tipos_ContratosRouter'); 
const residentesRouter = require('./router/ResidentesRouter');      
const usuariosRouter = require('./router/UsuariosRouter');      
const cajaRouter = require('./router/CajaRouter'); 
const resoluciones_facturasRouter = require('./router/Resoluciones_facturasRouter');
const contratosResidentesRouter = require('./router/Contratos_ResidentesRouter'); 
const empresasRouter = require('./router/EmpresasRouter');
const empresaProyectoRouter = require('./router/Empresa_proyectoRouter');
const proyectoRouter = require('./router/ProyectoRouter');
const bitacoraRouter = require('./router/BitacoraRouter'); 
const pagosRouter = require('./router/PagosRouter');
const pagosDetalleRouter = require('./router/Pagos_DetalleRouter');
const cajaIngresosRouter = require('./router/Caja_ingresosRouter');
const asignarCorrelativoRouter = require('./router/Asignar_CorrelativoRouter');
const cuadreFactRouter = require('./router/cuadreFactRouter');

// 🔴 IMPORTAR ENRUTADORES DE LOS NUEVOS MÓDULOS
const anulacionDeudaRouter = require('./router/Anulacion_DeudaRouter');
const morosidadRouter = require('./router/MorosidadRouter');
const serviciosRouter = require('./router/ServiciosRouter');
const servicioRouter = require('./router/Servicio/ServicioRouter');
const rolesRouter = require('./router/RolesRouter');
const pagosExtraordinariosRouter = require('./router/Pagos_ExtraordinariosRouter');
const cobrosAsignadosRouter = require('./router/CobrosAsignadosRouter');
const estadoCuentaRouter = require('./router/Estado_CuentaRouter');
const cuentaEstadoRouter = require('./router/CuentaEstadoRouter');
const convenioRouter = require('./router/ConvenioRouter');
const dashboardRouter = require('./router/DashboardRouter');


// 2. Declarar los prefijos de la API global existentes
app.use('/api/tipos_contratos', tipos_contratosRouter); 
app.use('/api/usuarios', usuariosRouter);                         
app.use('/api/residentes', residentesRouter);                     
app.use('/api/caja', cajaRouter); 
app.use('/api/resoluciones_facturas', resoluciones_facturasRouter);
app.use('/api/contratos_residentes', contratosResidentesRouter);
app.use('/api/empresas', empresasRouter);
app.use('/api/empresa_proyecto', empresaProyectoRouter);
app.use('/api/proyectos', proyectoRouter);
app.use('/api/bitacora', bitacoraRouter);
app.use('/api/pagos', pagosRouter);
app.use('/api/pagos_detalle', pagosDetalleRouter);
app.use('/api/caja_ingresos', cajaIngresosRouter);
app.use('/api/asignar_correlativo', asignarCorrelativoRouter);
app.use('/api/cuadre_fact', cuadreFactRouter);

// 🔴 INYECTAR LAS RUTAS DE LOS NUEVOS MÓDULOS A LA API
app.use('/api/anulacion_deuda', anulacionDeudaRouter);
app.use('/api/morosidad', morosidadRouter);
app.use('/api/servicios', serviciosRouter);
app.use('/api/servicio', servicioRouter);
app.use('/api/roles', rolesRouter);
app.use('/api/pagos_extraordinarios', pagosExtraordinariosRouter);
app.use('/api/cobros_asignados', cobrosAsignadosRouter);
app.use('/api/estado_cuenta', estadoCuentaRouter);
app.use('/api/cuenta_estado', cuentaEstadoRouter);
app.use('/api/convenio', convenioRouter);
app.use('/api/dashboard', dashboardRouter);

ensureSchema();
ensurePerformanceIndexes();

const clientBuildPath = path.join(__dirname, '..', 'cliente', 'build');
const clientIndexPath = path.join(clientBuildPath, 'index.html');
const hasClientBuild = fs.existsSync(clientIndexPath);

if (hasClientBuild) {
    app.use(express.static(clientBuildPath));

    app.get('/health', (req, res) => {
        res.status(200).json({ ok: true, status: 'healthy' });
    });

    app.get(/^\/(?!api\/).*/, (req, res) => {
        res.sendFile(clientIndexPath);
    });
} else {
    app.get('/', (req, res) => {
        res.status(200).json({
            ok: true,
            message: 'API backend running successfully.',
            frontend: 'not built yet'
        });
    });
}

// 3. Inicialización del servidor central
const PORT = Number(process.env.PORT || 3001);

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor central corriendo perfectamente en el puerto ${PORT}`);
});
