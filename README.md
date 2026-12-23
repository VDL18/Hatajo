# Control Ganadero — PWA Offline-First (Fase 1)

Aplicación web progresiva (PWA) estática y 100 % funcional sin conexión a internet para control ganadero, inventario de hato, reproducción bovina (IA / IATF) y manejo sanitario en campo.

## Arquitectura Técnica (Reglas Estrictas)
- **Estático puro**: HTML5, CSS3 y JavaScript ES6+ estándar sin frameworks ni compiladores.
- **Cero dependencias externas**: Tipografía nativa del sistema e íconos SVG/PNG locales.
- **Rutas relativas (`./`)**: Compatible de forma directa con GitHub Pages bajo subruta (`/ControlGanadero_/`).
- **Almacenamiento local fijo (`ControlGanaderoDB` v1)**: 8 *object stores* en IndexedDB (`animales`, `reproduccion`, `termo_semen`, `manejo_sanidad`, `pesajes`, `potreros`, `fotos`, `config`) con UUID v4, marcas ISO (`created_at`, `updated_at`) y borrado lógico (`deleted`).
- **Respaldo y fusión entre dispositivos**: Exportación liviana `.json` (excluyendo `fotos`) y fusión atómica con validación previa conservando siempre el registro con `updated_at` más reciente.