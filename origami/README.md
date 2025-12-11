# Simple PDF Reader Application

This project is a simple PDF reader application built using React and PDF.js. It provides functionalities for page navigation and text selection, allowing users to interact with PDF documents seamlessly.

## Features

- View PDF documents using PDF.js
- Navigate between pages
- Select and copy text from the PDF
- Responsive design with dark mode support

## Project Structure

```
origami
├── src
│   ├── App.css               # Styles for the application
│   ├── App.tsx               # Main application component
│   ├── main.tsx              # Entry point of the application
│   ├── vite-env.d.ts         # TypeScript definitions for Vite
│   ├── assets                 # Static assets (images, fonts)
│   ├── lib
│   │   └── utils.ts          # Utility functions
│   ├── components
│   │   ├── PDFViewer.tsx     # Component for rendering PDF documents
│   │   ├── PageNavigation.tsx # Component for page navigation
│   │   ├── Toolbar.tsx       # Component for toolbar controls
│   │   └── TextSelection.tsx  # Component for text selection
│   ├── hooks
│   │   ├── usePDFDocument.ts  # Custom hook for managing PDF document state
│   │   ├── usePageNavigation.ts# Custom hook for page navigation
│   │   └── useTextSelection.ts # Custom hook for text selection
│   ├── types
│   │   └── pdf.ts            # TypeScript types for PDF documents
│   └── utils
│       └── pdfHelpers.ts     # Helper functions for PDF.js
├── package.json               # npm configuration file
├── tsconfig.json              # TypeScript configuration file
└── vite.config.ts             # Vite configuration file
```

## Installation

1. Clone the repository:
   ```
   git clone <repository-url>
   cd origami
   ```

2. Install dependencies:
   ```
   npm install
   ```

3. Start the development server:
   ```
   npm run dev
   ```

## Usage

- Open the application in your browser.
- Upload a PDF document to view it.
- Use the toolbar to zoom in/out and navigate through pages.
- Select text within the PDF for copying or highlighting.

## Contributing

Contributions are welcome! Please open an issue or submit a pull request for any enhancements or bug fixes.

## License

This project is licensed under the MIT License.