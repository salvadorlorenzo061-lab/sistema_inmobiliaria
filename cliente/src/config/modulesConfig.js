// Importar todos los componentes
import Residentes from '../componentes/Residentes';
import Usuarios from '../componentes/Usuarios';
import TiposContrato from '../componentes/Tipos_contratos';
import Caja from '../componentes/Caja';
import Bitacora from '../componentes/Bitacora';
import Empresas from '../componentes/Empresas';
import EmpresaProyecto from '../componentes/Empresa_proyecto';
import Proyecto from '../componentes/Proyecto';
import ResolucionesFacturasComponent from '../componentes/Resoluciones_facturas';
import ContratosResidentesComponent from '../componentes/Contratos_Residentes';
import AnulacionDeuda from '../componentes/AnulacionDeuda';
import Morosidad from '../componentes/Morosidad';
import Servicios from '../componentes/Servicios';
import Servicio from '../componentes/Servicio/Servicio';
import Roles from '../componentes/Roles';
import PagosExtraordinarios from '../componentes/PagosExtraordinarios';
import CobrosAsignados from '../componentes/CobrosAsignados';
import Pagos from '../componentes/Pagos';
import PagosDetalle from '../componentes/Pagos_detalle';
import EstadoCuenta from '../componentes/Estado_Cuenta';
import EstadoCuentaResumen from '../componentes/EstadoCuenta';
import CuentaEstado from '../componentes/CuentaEstado';
import MenuGeneral from '../componentes/MenuGeneral';
import AsignarCorrelativo from '../componentes/Asignar_correlativo';
import CuadreFact from '../componentes/cuadreFact';
import Convenio from '../componentes/Convenio';
import ReporteFacturas from '../componentes/ReporteFacturas';
import Dashboard from '../componentes/Dashboard';

// Configuración de módulos - Aquí es donde agregas o quitas módulos
export const modulesConfig = [
  {
    id: 'menu_general',
    label: 'Menu General',
    icon: '🧭',
    path: '/menu_general',
    component: MenuGeneral,
    category: 'Sistema'
  },
  {
    id: 'residentes',
    label: 'Clientes',
    icon: '🏡',
    path: '/residentes',
    component: Residentes,
    category: 'Sistema'
  },
  {
    id: 'usuarios',
    label: 'Usuarios',
    icon: '👨‍⚖️',
    path: '/usuarios',
    component: Usuarios,
    category: 'Sistema'
  },
  {
    id: 'roles',
    label: 'Roles Sistema',
    icon: '🔑',
    path: '/roles',
    component: Roles,
    category: 'Sistema'
  },
  {
    id: 'contratos_residentes',
    label: 'Contratos Legales',
    icon: '✍️',
    path: '/contratos_residentes',
    component: ContratosResidentesComponent,
    category: 'Sistema'
  },
  {
    id: 'tipos_contratos',
    label: 'Modalidades Contrato',
    icon: '🗺️',
    path: '/tipos_contratos',
    component: TiposContrato,
    category: 'Sistema'
  },
  {
    id: 'servicios',
    label: 'Catálogo Servicios',
    icon: '💧',
    path: '/servicios',
    component: Servicios,
    category: 'Sistema'
  },
  {
    id: 'servicio',
    label: 'Servicio',
    icon: '💧',
    path: '/servicio',
    component: Servicio,
    category: 'Sistema'
  },
  {
    id: 'caja',
    label: 'Caja (General)',
    icon: '🗄️',
    path: '/caja',
    component: Caja,
    category: 'Caja'
  },
  {
    id: 'caja_ingresos',
    label: 'Caja Ingresos Manual',
    icon: '💰',
    path: '/caja_ingresos',
    component: Caja,
    category: 'Caja'
  },
  {
    id: 'morosidad',
    label: 'Mora y Atrasos',
    icon: '🚨',
    path: '/morosidad',
    component: Morosidad,
    category: 'Caja'
  },
  {
    id: 'convenio',
    label: 'Convenio de Pagos',
    icon: '🤝',
    path: '/convenio',
    component: Convenio,
    category: 'Caja'
  },
  {
    id: 'anulacion_deuda',
    label: 'Anular Cobro',
    icon: '❌',
    path: '/anulacion_deuda',
    component: AnulacionDeuda,
    category: 'Caja'
  },
  {
    id: 'pagos_extraordinarios',
    label: 'Cobros Extra',
    icon: '⚠️',
    path: '/pagos_extraordinarios',
    component: PagosExtraordinarios,
    category: 'Caja'
  },
  {
    id: 'cobros_asignados',
    label: 'Cobros Asignados',
    icon: '🧾',
    path: '/cobros_asignados',
    component: CobrosAsignados,
    category: 'Caja'
  },
  {
    id: 'pagos',
    label: 'Pagos',
    icon: '💳',
    path: '/pagos',
    component: Pagos,
    category: 'Caja'
  },
  {
    id: 'pagos_detalle',
    label: 'Detalle Pagos',
    icon: '📋',
    path: '/pagos_detalle',
    component: PagosDetalle,
    category: 'Caja'
  },
  {
    id: 'dashboard_financiero',
    label: 'Dashboard Financiero',
    icon: '📈',
    path: '/dashboard_financiero',
    component: Dashboard,
    category: 'Reportes'
  },
  {
    id: 'reporte_facturas',
    label: 'Reporte de Facturas',
    icon: '📊',
    path: '/reporte_facturas',
    component: ReporteFacturas,
    category: 'Reportes'
  },
  {
    id: 'asignar_correlativo',
    label: 'Cuadre de Facturación',
    icon: '🧾',
    path: '/asignar_correlativo',
    component: AsignarCorrelativo,
    category: 'Caja'
  },
  {
    id: 'cuadre_fact',
    label: 'Cuadre de Facturación Nuevo',
    icon: '📑',
    path: '/cuadre_fact',
    component: CuadreFact,
    category: 'Caja'
  },
  {
    id: 'resoluciones_facturas',
    label: 'Resoluciones Facturas',
    icon: '🖨️',
    path: '/resoluciones_facturas',
    component: ResolucionesFacturasComponent,
    category: 'Reportes'
  },
  {
    id: 'bitacora',
    label: 'Bitácora',
    icon: '🕒',
    path: '/bitacora',
    component: Bitacora,
    category: 'Reportes'
  },
  {
    id: 'estado_cuenta',
    label: 'Detalle de Pagos',
    icon: '📋',
    path: '/estado_cuenta',
    component: EstadoCuenta,
    category: 'Reportes'
  },
  {
    id: 'estado_cuenta_resumen',
    label: 'Estado de Cuenta',
    icon: '📄',
    path: '/estado_cuenta_resumen',
    component: EstadoCuentaResumen,
    category: 'Reportes'
  },
  {
    id: 'cuenta_estado_capital',
    label: 'Tabla de Amortización',
    icon: '🧮',
    path: '/cuenta_estado_capital',
    component: CuentaEstado,
    category: 'Caja'
  },
  {
    id: 'empresas',
    label: 'Empresa',
    icon: '🏢',
    path: '/empresas',
    component: Empresas,
    category: 'Sistema'
  },
  {
    id: 'empresa_proyecto',
    label: 'Empresa-Proyecto',
    icon: '🧩',
    path: '/empresa_proyecto',
    component: EmpresaProyecto,
    category: 'Sistema'
  },
  {
    id: 'proyectos',
    label: 'Proyectos',
    icon: '📁',
    path: '/proyectos',
    component: Proyecto,
    category: 'Sistema'
  }
];

// Obtener módulos por categoría
export const getModulesByCategory = (category) => {
  return modulesConfig.filter(module => module.category === category);
};

// Obtener todas las categorías únicas
export const getAllCategories = () => {
  return [...new Set(modulesConfig.map(module => module.category))];
};

// Obtener un módulo por ID
export const getModuleById = (id) => {
  return modulesConfig.find(module => module.id === id);
};
