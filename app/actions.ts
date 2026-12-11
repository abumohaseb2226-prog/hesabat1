'use server'
import { PrismaClient } from "@prisma/client";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";
import {
  postRegularSalesOrderToLedger,
  postSalesReturnToLedger,
  postExchangeSaleToLedger,
  postExchangeDifferenceToLedger,
  postPaymentToLedger,
  postEmployeePaymentToLedger,
  postSalaryAccrualToLedger,
} from "@/lib/accounting-engine";

const prisma = new PrismaClient();

// معامل التحويل (عدد القطع في الدزينة أو الوحدة)
const PIECES_PER_UNIT = 1;

// ==========================================
// 0. إدارة الإعدادات (Settings) - تم النقل هنا
// ==========================================

export async function getSettings() {
  let settings = await prisma.settings.findFirst();
  if (!settings) {
    settings = await prisma.settings.create({ data: {} });
  }
  return JSON.parse(JSON.stringify(settings));
}

export async function updateSettings(data: any) {
  try {
    const settings = await prisma.settings.findFirst();
    const settingsId = settings ? settings.id : "new";

    await prisma.settings.upsert({
      where: { id: settingsId },
      update: data,
      create: data,
    });

    revalidatePath("/admin/settings");
    return { success: true };
  } catch (e) {
    console.error(e);
    return { success: false, error: "حدث خطأ أثناء تحديث الإعدادات" };
  }
}

// ==========================================
// 1. العملاء (جلب وبحث وتحقق)
// ==========================================

export async function getCustomers() {
  try {
    const customers = await prisma.customer.findMany({
      take: 20,
      orderBy: { name: "asc" },
    });
    return JSON.parse(JSON.stringify(customers));
  } catch (error) {
    return [];
  }
}

export async function searchCustomers(term: string) {
  if (!term) return [];
  const normalizedTerm = term.replace(/[أإآ]/g, "ا");
  try {
    const customers = await prisma.$queryRaw`
      SELECT id, name, phone, "phone2", address, source 
      FROM "Customer"
      WHERE 
        TRANSLATE(name, 'أإآ', 'ااا') LIKE ${`%${normalizedTerm}%`}
        OR phone LIKE ${`%${term}%`}
        OR "phone2" LIKE ${`%${term}%`}
      LIMIT 50;
    `;
    return JSON.parse(JSON.stringify(customers));
  } catch (error) {
    console.error("Search Error:", error);
    return [];
  }
}

export async function checkCustomerPhone(phone: string) {
  if (!phone || phone.length < 5) return { exists: false };

  try {
    const existingCustomer = await prisma.customer.findFirst({
      where: {
        OR: [{ phone: { contains: phone } }, { phone2: { contains: phone } }],
      },
      select: { name: true, phone: true, phone2: true },
    });

    if (existingCustomer) {
      return {
        exists: true,
        name: existingCustomer.name,
        details: `الرقم مسجل باسم: ${existingCustomer.name}`,
      };
    }

    return { exists: false };
  } catch (error) {
    console.error("Phone Check Error:", error);
    return { exists: false, error: "حدث خطأ أثناء التحقق" };
  }
}

// ==========================================
// 2. الخزن والمنتجات وتنبيهات المخزون
// ==========================================

export async function getSafes() {
  try {
    const safes = await prisma.safe.findMany({ orderBy: { name: "asc" } });
    return JSON.parse(JSON.stringify(safes));
  } catch (error) {
    return [];
  }
}

// دالة لجلب كل المنتجات للبحث المحلي في الواجهة الأمامية
export async function getProductsForSearch() {
  try {
    const products = await prisma.product.findMany({
      include: {
        // نجلب مبيعات كل صنف لنحسب الرصيد الفعلي حالاً
        orderItems: {
          select: { quantity: true },
        },
      },
      orderBy: { modelNo: "asc" },
    });

    const logicalProducts = products.map((p) => {
      const initialPieces = p.stockQty || 0;

      // حساب إجمالي القطع المباعة
      const totalSoldPieces = p.orderItems.reduce((acc, item) => {
        return acc + (item.quantity || 0);
      }, 0);

      // الرصيد الفعلي بالقطع
      const actualCurrentStockPieces = initialPieces - totalSoldPieces;

      return {
        id: p.id,
        modelNo: p.modelNo,
        color: p.color,
        price: p.price,
        // نرسل الرصيد المحسوب بدلاً من المخزن في قاعدة البيانات
        currentStock: actualCurrentStockPieces,
        status: p.status,
        description: p.description,
        discount: p.discount,
      };
    });

    return JSON.parse(JSON.stringify(logicalProducts));
  } catch (error) {
    console.error("Error fetching products for search:", error);
    return [];
  }
}

export async function searchProducts(term: string) {
  if (!term || term.length < 2) return [];
  try {
    const products = await prisma.product.findMany({
      where: { modelNo: { contains: term, mode: "insensitive" } },
      orderBy: { modelNo: "asc" },
    });
    return JSON.parse(JSON.stringify(products));
  } catch (error) {
    return [];
  }
}

export async function getAdminStockAlerts() {
  try {
    const lowStockItems = await prisma.product.findMany({
      where: {
        status: "CLOSED",
        currentStock: {
          lte: 4,
        },
      },
      select: {
        id: true,
        modelNo: true,
        color: true,
        currentStock: true,
        description: true,
      },
      orderBy: {
        currentStock: "asc",
      },
    });

    return {
      count: lowStockItems.length,
      items: JSON.parse(JSON.stringify(lowStockItems)),
    };
  } catch (error) {
    console.error("Stock Alert Error:", error);
    return { count: 0, items: [] };
  }
}

// ==========================================
// 3. إدارة الأوردرات (Create, Get, Delete, Update)
// ==========================================

export async function createOrder(data: any, userId: string) {
  const {
    customerId,
    warehouseId,
    items,
    total,
    deposit,
    depositSplits,
    voucherAmount,
    currency,
    exchangeRate,
    notes,
    createdAt,
  } = data;

  const depositAmount = parseFloat(deposit) || 0;
  const orderCurrency = currency || "EGP";
  const orderExchangeRate = orderCurrency === "EGP" ? 1 : parseFloat(exchangeRate) || 0;

  if (!customerId) {
    return { success: false, error: "يرجى اختيار العميل." };
  }

  if (!warehouseId) {
    return { success: false, error: "يرجى اختيار مخزن الصرف / التسليم." };
  }

  if (!items || items.length === 0) {
    return { success: false, error: "لا توجد أصناف في الأوردر." };
  }

  if (orderCurrency !== "EGP" && orderExchangeRate <= 0) {
    return {
      success: false,
      error: "يجب إدخال سعر صرف العملة قبل حفظ أوردر بعملة غير الجنيه المصري.",
    };
  }

  if (depositAmount !== 0) {
    if (!depositSplits || depositSplits.length === 0) {
      return { success: false, error: "عند وجود حركة نقدية، يجب تحديد الخزنة." };
    }

    const splitsTotal = depositSplits.reduce(
      (sum: number, split: any) => sum + (parseFloat(split.amount) || 0),
      0
    );

    if (Math.abs(splitsTotal - depositAmount) > 0.01) {
      return {
        success: false,
        error: "مجموع تقسيمات المبلغ لا يساوي القيمة الإجمالية للحركة النقدية.",
      };
    }

    if (depositSplits.some((split: any) => !split.safeId)) {
      return { success: false, error: "يجب اختيار خزنة لكل تقسيمة." };
    }
  }

  const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
  const productQuantities = new Map<string, number>();
  const allVariants: any[] = [];

  for (const cartItem of items) {
    for (const variant of cartItem.variants || []) {
      const quantity = Number(variant.quantity) || 0;
      if (quantity === 0) continue;

      productQuantities.set(
        variant.productId,
        (productQuantities.get(variant.productId) || 0) + quantity * PIECES_PER_UNIT
      );
      allVariants.push({ ...variant, quantity });
    }
  }

  if (allVariants.length === 0) {
    return { success: false, error: "لا توجد كميات صالحة في الأوردر." };
  }

  const productIds = Array.from(productQuantities.keys());
  const orderDate = createdAt ? new Date(createdAt) : new Date();

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const [customer, warehouse, products, safes] = await Promise.all([
          tx.customer.findUnique({ where: { id: customerId } }),
          tx.warehouse.findUnique({ where: { id: warehouseId } }),
          tx.product.findMany({ where: { id: { in: productIds } } }),
          depositSplits?.length
            ? tx.safe.findMany({
                where: { id: { in: depositSplits.map((split: any) => split.safeId) } },
                select: { id: true, name: true },
              })
            : Promise.resolve([]),
        ]);

        if (!customer) throw new Error("العميل غير موجود.");
        if (!warehouse) throw new Error("مخزن الصرف غير موجود.");

        const productMap = new Map(products.map((product) => [product.id, product]));
        const safeNameMap = new Map(safes.map((safe) => [safe.id, safe.name]));

        for (const split of depositSplits || []) {
          if ((parseFloat(split.amount) || 0) !== 0 && !safeNameMap.has(split.safeId)) {
            throw new Error("إحدى الخزنات المختارة غير موجودة.");
          }
        }

        const insufficientStockItems: any[] = [];

        for (const productId of productIds) {
          const product = productMap.get(productId);
          const requestedPieces = productQuantities.get(productId)!;

          if (!product) {
            throw new Error(`الصنف بالمعرف ${productId} غير موجود.`);
          }

          if (product.status !== "OPEN" && product.currentStock < requestedPieces) {
            insufficientStockItems.push({
              productId: product.id,
              modelNo: product.modelNo,
              color: product.color,
              availableStock: Math.floor(product.currentStock / PIECES_PER_UNIT),
              requestedQty: Math.floor(requestedPieces / PIECES_PER_UNIT),
            });
          }
        }

        if (insufficientStockItems.length > 0) {
          const error: any = new Error("يوجد أصناف في السلة غير متاحة بالمخزون أو كميتها لا تكفي.");
          error.insufficientStockItems = insufficientStockItems;
          throw error;
        }

        let grossSalesAmount = 0;
        let salesDiscountAmount = 0;
        let salesReturnsGrossAmount = 0;
        let salesReturnsDiscountAmount = 0;
        let netTotalAmount = 0;
        let cogsAmount = 0;
        let returnedCogsAmount = 0;

        const orderItemsData = allVariants.map((variant) => {
          const product = productMap.get(variant.productId)!;
          const quantity = Number(variant.quantity) || 0;
          const finalPrice = Number(variant.price) || 0;
          const discountPercent = Number(variant.discountPercent) || 0;
          const basePrice =
            discountPercent > 0 && discountPercent < 100
              ? finalPrice / (1 - discountPercent / 100)
              : discountPercent >= 100
                ? product.price
                : finalPrice;

          const grossLineAmount = Math.abs(quantity) * basePrice;
          const netLineAmount = Math.abs(quantity) * finalPrice;
          const discountLineAmount = Math.max(0, grossLineAmount - netLineAmount);
          const lineCogs = Math.abs(quantity) * (Number(product.cost) || 0);

          if (quantity > 0) {
            grossSalesAmount += grossLineAmount;
            salesDiscountAmount += discountLineAmount;
            netTotalAmount += netLineAmount;
            cogsAmount += lineCogs;
          } else {
            salesReturnsGrossAmount += grossLineAmount;
            salesReturnsDiscountAmount += discountLineAmount;
            netTotalAmount -= netLineAmount;
            returnedCogsAmount += lineCogs;
          }

          return {
            productId: variant.productId,
            quantity,
            price: round2(basePrice),
            discountPercent,
          };
        });

        grossSalesAmount = round2(grossSalesAmount);
        salesDiscountAmount = round2(salesDiscountAmount);
        salesReturnsGrossAmount = round2(salesReturnsGrossAmount);
        salesReturnsDiscountAmount = round2(salesReturnsDiscountAmount);
        netTotalAmount = round2(netTotalAmount);
        cogsAmount = round2(cogsAmount);
        returnedCogsAmount = round2(returnedCogsAmount);

        const clientTotal = parseFloat(total);
        if (!Number.isNaN(clientTotal) && Math.abs(clientTotal - netTotalAmount) > 0.05) {
          throw new Error(
            `إجمالي الأوردر غير متطابق: المرسل ${clientTotal.toFixed(2)} والمحسوب ${netTotalAmount.toFixed(2)}.`
          );
        }

        const order = await tx.order.create({
          data: {
            userId,
            customerId,
            warehouseId,
            totalAmount: netTotalAmount,
            deposit: depositAmount,
            discount: round2(salesDiscountAmount - salesReturnsDiscountAmount),
            currency: orderCurrency,
            notes,
            safeId:
              depositSplits?.length === 1 && (parseFloat(depositSplits[0].amount) || 0) !== 0
                ? depositSplits[0].safeId
                : null,
            createdAt: orderDate,
          },
          include: { customer: true },
        });

        await tx.orderItem.createMany({
          data: orderItemsData.map((item) => ({ ...item, orderId: order.id })),
        });

        // Update both the general stock and the selected warehouse stock.
        for (const [productId, netQuantity] of productQuantities.entries()) {
          await tx.product.update({
            where: { id: productId },
            data: { currentStock: { decrement: netQuantity } },
          });

          await tx.warehouseStock.upsert({
            where: {
              warehouseId_productId: {
                warehouseId,
                productId,
              },
            },
            update: {
              quantity: { decrement: netQuantity },
            },
            create: {
              warehouseId,
              productId,
              quantity: -netQuantity,
            },
          });
        }

        const normalizedSplits = (depositSplits || [])
          .map((split: any) => ({
            safeId: split.safeId,
            safeName: safeNameMap.get(split.safeId) || null,
            amount: round2(parseFloat(split.amount) || 0),
          }))
          .filter((split: any) => split.amount !== 0);

        for (const split of normalizedSplits) {
          await tx.payment.create({
            data: {
              type: split.amount > 0 ? "PAYMENT_COLLECTION" : "OUT",
              amount: Math.abs(split.amount),
              currency: orderCurrency,
              safeId: split.safeId,
              userId,
              customerId,
              description:
                split.amount > 0
                  ? `تحصيل دفعة للأوردر رقم #${order.orderNo} للعميل: ${customer.name}`
                  : `مرتجع نقدي للأوردر رقم #${order.orderNo} للعميل: ${customer.name}`,
              createdAt: orderDate,
            },
          });
        }

        // Voucher remains an informational payment in Phase 1.
        // Its accounting treatment will be decided in a later phase.
        if ((parseFloat(voucherAmount) || 0) > 0) {
          await tx.payment.create({
            data: {
              type: "VOUCHER",
              amount: parseFloat(voucherAmount),
              currency: orderCurrency,
              safeId: null,
              userId,
              customerId,
              description: `قسيمة مشتريات للأوردر رقم #${order.orderNo} - خصم ظاهري`,
              createdAt: orderDate,
            },
          });
        }

        // Post the sale and its COGS to the chart of accounts in the same transaction.
        await postRegularSalesOrderToLedger(tx, {
          orderId: order.id,
          orderNo: order.orderNo,
          customerId,
          customerName: customer.name,
          netTotalAmount,
          grossSalesAmount,
          salesDiscountAmount,
          salesReturnsGrossAmount,
          salesReturnsDiscountAmount,
          depositSplits: normalizedSplits,
          cogsAmount,
          returnedCogsAmount,
          currency: orderCurrency,
          exchangeRate: orderExchangeRate,
          date: orderDate,
          userId,
        });

        return order;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    revalidatePath("/");
    revalidatePath("/admin/products");
    revalidatePath("/admin/notifications");
    revalidatePath("/orders/list");
    revalidatePath("/admin/cash-management");
    revalidatePath("/admin/warehouses");
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");
    revalidatePath(`/admin/reports/customer/${customerId}`);

    return { success: true, data: JSON.parse(JSON.stringify(result)) };
  } catch (error: any) {
    console.error("Error creating order:", error);
    return {
      success: false,
      error: error.message || "فشل إنشاء الطلب بسبب خطأ غير متوقع.",
      insufficientStockItems: error.insufficientStockItems,
    };
  }
}

export async function getOrderById(orderId: string) {
  if (!orderId) return null;
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: {
          include: {
            payments: { orderBy: { createdAt: "desc" } },
          },
        },
        user: true,
        items: { include: { product: true } },
      },
    });
    return JSON.parse(JSON.stringify(order));
  } catch (error) {
    return null;
  }
}

const roundMoney2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

async function deleteRegularSalesOrderJournals(tx: any, orderNo: number) {
  await tx.journalEntry.deleteMany({
    where: {
      reference: {
        in: [`ORD-${orderNo}`, `COGS-ORD-${orderNo}`],
      },
    },
  });
}

async function adjustWarehouseStock(
  tx: any,
  warehouseId: string | null | undefined,
  productId: string,
  quantityDelta: number
) {
  if (!warehouseId || quantityDelta === 0) return;

  await tx.warehouseStock.upsert({
    where: {
      warehouseId_productId: {
        warehouseId,
        productId,
      },
    },
    update: {
      quantity: { increment: quantityDelta },
    },
    create: {
      warehouseId,
      productId,
      quantity: quantityDelta,
    },
  });
}

export async function deleteOrder(orderId: string) {
  try {
    const deletedOrder = await prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            items: { include: { product: true } },
          },
        });

        if (!order) {
          throw new Error("لم يتم العثور على الطلب.");
        }

        const fulfilledItems = order.items.filter((item) => item.fulfilledQty > 0);
        if (fulfilledItems.length > 0) {
          const itemDetails = fulfilledItems
            .map(
              (item) =>
                `${item.product.modelNo} (الكمية المصروفة: ${item.fulfilledQty})`
            )
            .join(", ");
          throw new Error(
            `لا يمكن حذف الأوردر لوجود أصناف تم صرفها بالفعل: ${itemDetails}`
          );
        }

        const linkedReturnsCount = await tx.returnOrder.count({
          where: {
            OR: [{ originalOrderId: orderId }, { newOrderId: orderId }],
          },
        });

        if (linkedReturnsCount > 0) {
          throw new Error(
            "لا يمكن حذف الأوردر لوجود مرتجع أو استبدال مرتبط به. ألغِ المرتجع أولاً ثم احذف الأوردر."
          );
        }

        // Restore general and warehouse stock.
        const quantitiesByProduct = new Map<string, number>();
        for (const item of order.items) {
          quantitiesByProduct.set(
            item.productId,
            (quantitiesByProduct.get(item.productId) || 0) +
              item.quantity * PIECES_PER_UNIT
          );
        }

        for (const [productId, quantity] of quantitiesByProduct.entries()) {
          await tx.product.update({
            where: { id: productId },
            data: { currentStock: { increment: quantity } },
          });

          await adjustWarehouseStock(tx, order.warehouseId, productId, quantity);
        }

        // Delete deposit/refund and voucher payments created for this order.
        // The trailing space prevents order #12 from matching order #123.
        await tx.payment.deleteMany({
          where: {
            description: { contains: `للأوردر رقم #${order.orderNo} ` },
            type: { in: ["PAYMENT_COLLECTION", "OUT"] },
          },
        });

        await tx.payment.deleteMany({
          where: {
            description: `قسيمة مشتريات للأوردر رقم #${order.orderNo} - خصم ظاهري`,
            type: "VOUCHER",
          },
        });

        // Delete sales and COGS journals so the chart no longer contains
        // an orphaned entry for a deleted order.
        await deleteRegularSalesOrderJournals(tx, order.orderNo);

        const orderItemIds = order.items.map((item) => item.id);
        if (orderItemIds.length > 0) {
          await tx.fulfillmentLog.deleteMany({
            where: { orderItemId: { in: orderItemIds } },
          });
        }

        await tx.orderItem.deleteMany({ where: { orderId } });
        await tx.order.delete({ where: { id: orderId } });

        return order;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    revalidatePath("/orders/list");
    revalidatePath("/admin/notifications");
    revalidatePath("/admin/products");
    revalidatePath("/admin/cash-management");
    revalidatePath("/admin/warehouses");
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");
    revalidatePath(`/admin/reports/customer/${deletedOrder.customerId}`);

    return { success: true };
  } catch (error: any) {
    console.error("Error deleting order:", error);
    return { success: false, error: error.message || "فشل حذف الطلب" };
  }
}

export async function updateOrder(orderId: string, data: any) {
  const {
    customerId,
    warehouseId,
    items,
    total,
    deposit,
    depositSplits,
    voucherAmount,
    currency,
    exchangeRate,
    notes,
  } = data;

  const newDepositAmount = parseFloat(deposit) || 0;
  const newVoucherAmount = parseFloat(voucherAmount) || 0;
  const orderCurrency = currency || "EGP";

  if (!customerId) {
    return { success: false, error: "يرجى اختيار العميل." };
  }

  if (!warehouseId) {
    return { success: false, error: "يرجى اختيار مخزن الصرف / التسليم." };
  }

  if (!items || items.length === 0) {
    return { success: false, error: "لا توجد أصناف في الأوردر." };
  }

  if (newDepositAmount !== 0) {
    if (!depositSplits || depositSplits.length === 0) {
      return { success: false, error: "عند وجود حركة نقدية، يجب تحديد الخزنة." };
    }

    const splitsTotal = depositSplits.reduce(
      (sum: number, split: any) => sum + (parseFloat(split.amount) || 0),
      0
    );

    if (Math.abs(splitsTotal - newDepositAmount) > 0.01) {
      return {
        success: false,
        error: "مجموع تقسيمات المبلغ لا يساوي القيمة الإجمالية للحركة النقدية.",
      };
    }

    if (depositSplits.some((split: any) => !split.safeId)) {
      return { success: false, error: "يجب اختيار خزنة لكل تقسيمة." };
    }
  }

  const newVariants: any[] = [];
  for (const cartItem of items) {
    for (const variant of cartItem.variants || []) {
      const quantity = Number(variant.quantity) || 0;
      if (quantity === 0) continue;
      newVariants.push({ ...variant, quantity });
    }
  }

  if (newVariants.length === 0) {
    return { success: false, error: "لا توجد كميات صالحة في الأوردر." };
  }

  try {
    const updatedOrder = await prisma.$transaction(
      async (tx) => {
        const existingOrder = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            customer: true,
            items: { include: { product: true } },
          },
        });

        if (!existingOrder) {
          throw new Error("لم يتم العثور على الطلب المراد تحديثه.");
        }

        const linkedReturnsCount = await tx.returnOrder.count({
          where: {
            OR: [{ originalOrderId: orderId }, { newOrderId: orderId }],
          },
        });

        if (linkedReturnsCount > 0) {
          throw new Error(
            "لا يمكن تعديل الأوردر لوجود مرتجع أو استبدال مرتبط به. ألغِ المرتجع أولاً ثم عدّل الأوردر."
          );
        }

        const productIds = Array.from(
          new Set([
            ...existingOrder.items.map((item) => item.productId),
            ...newVariants.map((variant) => variant.productId),
          ])
        );

        const [customer, warehouse, products, safes, oldJournal] = await Promise.all([
          tx.customer.findUnique({ where: { id: customerId } }),
          tx.warehouse.findUnique({ where: { id: warehouseId } }),
          tx.product.findMany({ where: { id: { in: productIds } } }),
          depositSplits?.length
            ? tx.safe.findMany({
                where: {
                  id: { in: depositSplits.map((split: any) => split.safeId) },
                },
                select: { id: true, name: true },
              })
            : Promise.resolve([]),
          tx.journalEntry.findFirst({
            where: { reference: `ORD-${existingOrder.orderNo}` },
            include: { lines: true },
          }),
        ]);

        if (!customer) throw new Error("العميل غير موجود.");
        if (!warehouse) throw new Error("مخزن الصرف غير موجود.");

        const productMap = new Map(products.map((product) => [product.id, product]));
        const safeNameMap = new Map(safes.map((safe) => [safe.id, safe.name]));

        for (const split of depositSplits || []) {
          if ((parseFloat(split.amount) || 0) !== 0 && !safeNameMap.has(split.safeId)) {
            throw new Error("إحدى الخزنات المختارة غير موجودة.");
          }
        }

        const inferredExchangeRate =
          oldJournal?.lines.find(
            (line) => line.currency === orderCurrency && line.exchangeRate > 0
          )?.exchangeRate || 0;
        const orderExchangeRate =
          orderCurrency === "EGP"
            ? 1
            : parseFloat(exchangeRate) || inferredExchangeRate;

        if (orderCurrency !== "EGP" && orderExchangeRate <= 0) {
          throw new Error(
            "يجب إدخال سعر صرف العملة قبل تعديل أوردر بعملة غير الجنيه المصري."
          );
        }

        // Aggregate old and new quantities by product for stock movements.
        const oldQuantities = new Map<string, number>();
        for (const item of existingOrder.items) {
          oldQuantities.set(
            item.productId,
            (oldQuantities.get(item.productId) || 0) +
              item.quantity * PIECES_PER_UNIT
          );
        }

        const newQuantities = new Map<string, number>();
        for (const variant of newVariants) {
          newQuantities.set(
            variant.productId,
            (newQuantities.get(variant.productId) || 0) +
              variant.quantity * PIECES_PER_UNIT
          );
        }

        // Validate products and closed-product stock availability.
        for (const productId of productIds) {
          const product = productMap.get(productId);
          if (!product) throw new Error(`الصنف بالمعرف ${productId} غير موجود.`);

          const quantityIncrease =
            (newQuantities.get(productId) || 0) - (oldQuantities.get(productId) || 0);

          if (
            quantityIncrease > 0 &&
            product.status !== "OPEN" &&
            product.currentStock < quantityIncrease
          ) {
            throw new Error(
              `عذراً، الكمية الإضافية للصنف ${product.modelNo} - لون: ${product.color} غير متاحة.`
            );
          }
        }

        // Preserve order item IDs where possible by matching product,
        // final price, and discount percentage.
        const itemKey = (productId: string, finalPrice: number, discountPercent: number) =>
          `${productId}|${roundMoney2(finalPrice).toFixed(2)}|${discountPercent || 0}`;

        const oldItemsMap = new Map<string, any>();
        for (const oldItem of existingOrder.items) {
          const finalPrice =
            oldItem.price * (1 - (oldItem.discountPercent || 0) / 100);
          oldItemsMap.set(
            itemKey(oldItem.productId, finalPrice, oldItem.discountPercent || 0),
            oldItem
          );
        }

        const newItemsMap = new Map<string, any>();
        for (const variant of newVariants) {
          const finalPrice = Number(variant.price) || 0;
          const discountPercent = Number(variant.discountPercent) || 0;
          const key = itemKey(variant.productId, finalPrice, discountPercent);

          if (newItemsMap.has(key)) {
            newItemsMap.get(key).quantity += variant.quantity;
          } else {
            newItemsMap.set(key, {
              productId: variant.productId,
              quantity: variant.quantity,
              price: finalPrice,
              discountPercent,
            });
          }
        }

        const itemsToDelete = existingOrder.items.filter((oldItem) => {
          const finalPrice =
            oldItem.price * (1 - (oldItem.discountPercent || 0) / 100);
          return !newItemsMap.has(
            itemKey(oldItem.productId, finalPrice, oldItem.discountPercent || 0)
          );
        });

        const itemsToAdd: any[] = [];
        const itemsToUpdate: any[] = [];

        for (const [key, newItem] of newItemsMap.entries()) {
          const oldItem = oldItemsMap.get(key);
          if (oldItem) {
            if (newItem.quantity < oldItem.fulfilledQty) {
              throw new Error(
                `لا يمكن تخفيض كمية الصنف ${oldItem.product.modelNo} لأقل من الكمية التي تم صرفها (${oldItem.fulfilledQty}).`
              );
            }
            itemsToUpdate.push({ oldItem, newItem });
          } else {
            itemsToAdd.push(newItem);
          }
        }

        for (const itemToDelete of itemsToDelete) {
          if (itemToDelete.fulfilledQty > 0) {
            throw new Error(
              `لا يمكن حذف الصنف ${itemToDelete.product.modelNo} لأنه تم صرف كميات منه بالفعل.`
            );
          }
        }

        // Calculate accounting totals from the new variants.
        let grossSalesAmount = 0;
        let salesDiscountAmount = 0;
        let salesReturnsGrossAmount = 0;
        let salesReturnsDiscountAmount = 0;
        let netTotalAmount = 0;
        let cogsAmount = 0;
        let returnedCogsAmount = 0;

        for (const variant of newVariants) {
          const product = productMap.get(variant.productId)!;
          const quantity = Number(variant.quantity) || 0;
          const finalPrice = Number(variant.price) || 0;
          const discountPercent = Number(variant.discountPercent) || 0;
          const basePrice =
            discountPercent > 0 && discountPercent < 100
              ? finalPrice / (1 - discountPercent / 100)
              : discountPercent >= 100
                ? product.price
                : finalPrice;

          const grossLineAmount = Math.abs(quantity) * basePrice;
          const netLineAmount = Math.abs(quantity) * finalPrice;
          const discountLineAmount = Math.max(0, grossLineAmount - netLineAmount);
          const lineCogs = Math.abs(quantity) * (Number(product.cost) || 0);

          if (quantity > 0) {
            grossSalesAmount += grossLineAmount;
            salesDiscountAmount += discountLineAmount;
            netTotalAmount += netLineAmount;
            cogsAmount += lineCogs;
          } else {
            salesReturnsGrossAmount += grossLineAmount;
            salesReturnsDiscountAmount += discountLineAmount;
            netTotalAmount -= netLineAmount;
            returnedCogsAmount += lineCogs;
          }
        }

        grossSalesAmount = roundMoney2(grossSalesAmount);
        salesDiscountAmount = roundMoney2(salesDiscountAmount);
        salesReturnsGrossAmount = roundMoney2(salesReturnsGrossAmount);
        salesReturnsDiscountAmount = roundMoney2(salesReturnsDiscountAmount);
        netTotalAmount = roundMoney2(netTotalAmount);
        cogsAmount = roundMoney2(cogsAmount);
        returnedCogsAmount = roundMoney2(returnedCogsAmount);

        const clientTotal = parseFloat(total);
        if (!Number.isNaN(clientTotal) && Math.abs(clientTotal - netTotalAmount) > 0.05) {
          throw new Error(
            `إجمالي الأوردر غير متطابق: المرسل ${clientTotal.toFixed(2)} والمحسوب ${netTotalAmount.toFixed(2)}.`
          );
        }

        // Update general stock by net difference and warehouse stock by
        // reversing the old warehouse quantity and applying the new one.
        for (const productId of productIds) {
          const oldQuantity = oldQuantities.get(productId) || 0;
          const newQuantity = newQuantities.get(productId) || 0;
          const netDifference = newQuantity - oldQuantity;

          if (netDifference !== 0) {
            await tx.product.update({
              where: { id: productId },
              data: { currentStock: { decrement: netDifference } },
            });
          }

          if (existingOrder.warehouseId === warehouseId) {
            await adjustWarehouseStock(tx, warehouseId, productId, -netDifference);
          } else {
            await adjustWarehouseStock(
              tx,
              existingOrder.warehouseId,
              productId,
              oldQuantity
            );
            await adjustWarehouseStock(tx, warehouseId, productId, -newQuantity);
          }
        }

        // Apply item deletions, additions, and updates.
        for (const itemToDelete of itemsToDelete) {
          await tx.orderItem.delete({ where: { id: itemToDelete.id } });
        }

        for (const itemToAdd of itemsToAdd) {
          const product = productMap.get(itemToAdd.productId)!;
          const discountPercent = itemToAdd.discountPercent || 0;
          const basePrice =
            discountPercent > 0 && discountPercent < 100
              ? itemToAdd.price / (1 - discountPercent / 100)
              : discountPercent >= 100
                ? product.price
                : itemToAdd.price;

          await tx.orderItem.create({
            data: {
              orderId,
              productId: itemToAdd.productId,
              quantity: itemToAdd.quantity,
              price: roundMoney2(basePrice),
              discountPercent,
            },
          });
        }

        for (const { oldItem, newItem } of itemsToUpdate) {
          const product = productMap.get(newItem.productId)!;
          const discountPercent = newItem.discountPercent || 0;
          const basePrice =
            discountPercent > 0 && discountPercent < 100
              ? newItem.price / (1 - discountPercent / 100)
              : discountPercent >= 100
                ? product.price
                : newItem.price;

          await tx.orderItem.update({
            where: { id: oldItem.id },
            data: {
              quantity: newItem.quantity,
              price: roundMoney2(basePrice),
              discountPercent,
            },
          });
        }

        // Replace all deposit/refund payments, including negative OUT splits.
        await tx.payment.deleteMany({
          where: {
            description: { contains: `للأوردر رقم #${existingOrder.orderNo} ` },
            type: { in: ["PAYMENT_COLLECTION", "OUT"] },
          },
        });

        const normalizedSplits = (depositSplits || [])
          .map((split: any) => ({
            safeId: split.safeId,
            safeName: safeNameMap.get(split.safeId) || null,
            amount: roundMoney2(parseFloat(split.amount) || 0),
          }))
          .filter((split: any) => split.amount !== 0);

        for (const split of normalizedSplits) {
          await tx.payment.create({
            data: {
              type: split.amount > 0 ? "PAYMENT_COLLECTION" : "OUT",
              amount: Math.abs(split.amount),
              currency: orderCurrency,
              safeId: split.safeId,
              userId: existingOrder.userId,
              customerId,
              description:
                split.amount > 0
                  ? `تحصيل دفعة للأوردر رقم #${existingOrder.orderNo} للعميل: ${customer.name}`
                  : `مرتجع نقدي للأوردر رقم #${existingOrder.orderNo} للعميل: ${customer.name}`,
              createdAt: existingOrder.createdAt,
            },
          });
        }

        // Voucher remains informational in this phase.
        const voucherDescription = `قسيمة مشتريات للأوردر رقم #${existingOrder.orderNo} - خصم ظاهري`;
        const existingVoucher = await tx.payment.findFirst({
          where: { description: voucherDescription, type: "VOUCHER" },
        });

        if (newVoucherAmount > 0) {
          if (existingVoucher) {
            await tx.payment.update({
              where: { id: existingVoucher.id },
              data: {
                amount: newVoucherAmount,
                customerId,
                currency: orderCurrency,
                createdAt: existingOrder.createdAt,
              },
            });
          } else {
            await tx.payment.create({
              data: {
                type: "VOUCHER",
                amount: newVoucherAmount,
                currency: orderCurrency,
                safeId: null,
                userId: existingOrder.userId,
                customerId,
                description: voucherDescription,
                createdAt: existingOrder.createdAt,
              },
            });
          }
        } else if (existingVoucher) {
          await tx.payment.delete({ where: { id: existingVoucher.id } });
        }

        const order = await tx.order.update({
          where: { id: orderId },
          data: {
            customerId,
            warehouseId,
            totalAmount: netTotalAmount,
            deposit: newDepositAmount,
            discount: roundMoney2(salesDiscountAmount - salesReturnsDiscountAmount),
            currency: orderCurrency,
            safeId:
              normalizedSplits.length === 1 ? normalizedSplits[0].safeId : null,
            notes,
          },
        });

        // Remove the old journals and repost the updated order. If the
        // order predates Phase 1 and has no journals, this also posts it.
        await deleteRegularSalesOrderJournals(tx, existingOrder.orderNo);

        await postRegularSalesOrderToLedger(tx, {
          orderId,
          orderNo: existingOrder.orderNo,
          customerId,
          customerName: customer.name,
          netTotalAmount,
          grossSalesAmount,
          salesDiscountAmount,
          salesReturnsGrossAmount,
          salesReturnsDiscountAmount,
          depositSplits: normalizedSplits,
          cogsAmount,
          returnedCogsAmount,
          currency: orderCurrency,
          exchangeRate: orderExchangeRate,
          date: existingOrder.createdAt,
          userId: existingOrder.userId,
        });

        return order;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    revalidatePath("/orders/list");
    revalidatePath(`/orders/${orderId}/edit`);
    revalidatePath("/admin/notifications");
    revalidatePath("/admin/products");
    revalidatePath("/admin/cash-management");
    revalidatePath("/admin/warehouses");
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");
    revalidatePath(`/admin/reports/customer/${customerId}`);

    return { success: true, data: JSON.parse(JSON.stringify(updatedOrder)) };
  } catch (error: any) {
    console.error("Error updating order:", error);
    return { success: false, error: error.message || "فشل تحديث الطلب" };
  }
}


export async function getUserOrders(userId: string) {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    let whereCondition = {};
    if (
      user?.role !== "ADMIN" &&
      user?.role !== "OWNER" &&
      user?.role !== "ACCOUNTANT"
    ) {
      whereCondition = { userId: userId };
    }
    // Using `include` is the correct and robust way to get all scalar fields (like orderNo)
    // and the specified relations.
    const orders = await prisma.order.findMany({
      where: whereCondition,
      include: {
        customer: true,
        user: true,
        items: {
          include: {
            product: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 5000,
    });
    return { orders: JSON.parse(JSON.stringify(orders)), userRole: user?.role };
  } catch (error) {
    console.error("Error in getUserOrders:", error);
    return { orders: [], userRole: "EMPLOYEE" };
  }
}

// ==========================================
// 4. إدارة النقدية والموظفين
// ==========================================

export async function createPayment(data: any, userId: string) {
  const {
    type,
    amount,
    currency,
    exchangeRate,
    safeId,
    targetSafeId,
    description,
    customerId,
    vendorId,
    isExpense,
    expenseChartAccountId,
    expenseAccountName,
    costCenterId,
    paymentDate,
  } = data;

  const paymentAmount = roundMoney2(parseFloat(amount) || 0);
  const paymentCurrency = currency || "EGP";
  const paymentExchangeRate =
    paymentCurrency === "EGP" ? 1 : parseFloat(exchangeRate) || 0;
  const paymentType = type || "OUT";

  if (!userId) return { success: false, error: "المستخدم غير مسجل الدخول" };
  if (paymentAmount <= 0) {
    return { success: false, error: "المبلغ يجب أن يكون أكبر من صفر" };
  }
  if (!safeId) return { success: false, error: "يجب اختيار الخزنة" };
  if (paymentCurrency !== "EGP" && paymentExchangeRate <= 0) {
    return {
      success: false,
      error: "يجب إدخال سعر صرف العملة قبل حفظ حركة بعملة غير الجنيه المصري.",
    };
  }
  if (!["IN", "OUT", "TRANSFER"].includes(paymentType)) {
    return { success: false, error: "نوع الحركة النقدية غير صحيح" };
  }
  if (paymentType === "TRANSFER" && (!targetSafeId || targetSafeId === safeId)) {
    return { success: false, error: "يجب اختيار خزنة مستهدفة مختلفة للتحويل" };
  }
  if (paymentType === "IN" && !customerId && !vendorId) {
    return { success: false, error: "يجب تحديد العميل أو المورد المستلم منه" };
  }
  if (paymentType === "OUT" && !customerId && !vendorId && !isExpense) {
    return { success: false, error: "يجب تحديد الجهة (عميل أو مورد أو مصروفات)" };
  }

  try {
    const payment = await prisma.$transaction(async (tx) => {
      const [safe, targetSafe, customer, vendor] = await Promise.all([
        tx.safe.findUnique({ where: { id: safeId }, select: { id: true, name: true } }),
        targetSafeId
          ? tx.safe.findUnique({
              where: { id: targetSafeId },
              select: { id: true, name: true },
            })
          : Promise.resolve(null),
        customerId ? tx.customer.findUnique({ where: { id: customerId } }) : Promise.resolve(null),
        vendorId ? tx.vendor.findUnique({ where: { id: vendorId } }) : Promise.resolve(null),
      ]);

      if (!safe) throw new Error("الخزنة غير موجودة");
      if (targetSafeId && !targetSafe) throw new Error("الخزنة المستهدفة غير موجودة");
      if (customerId && !customer) throw new Error("العميل غير موجود");
      if (vendorId && !vendor) throw new Error("المورد غير موجود");

      const paymentDateValue = paymentDate
        ? new Date(String(paymentDate).includes("T") ? paymentDate : `${paymentDate}T12:00:00`)
        : new Date();

      const createdPayment = await tx.payment.create({
        data: {
          type: paymentType,
          amount: paymentAmount,
          currency: paymentCurrency,
          safeId,
          targetSafeId: paymentType === "TRANSFER" ? targetSafeId : null,
          description: description || null,
          customerId: customerId || null,
          vendorId: vendorId || null,
          userId,
          createdAt: paymentDateValue,
        },
      });

      if (vendor && paymentType !== "TRANSFER") {
        await tx.vendorTransaction.create({
          data: {
            vendorId: vendor.id,
            type: paymentType === "OUT" ? "PAYMENT" : "REFUND_IN",
            amount: paymentAmount,
            reference:
              paymentType === "OUT"
                ? `سند دفع #${createdPayment.receiptNo}`
                : `سند استرداد #${createdPayment.receiptNo}`,
            description: description || null,
            userId,
            createdAt: paymentDateValue,
          },
        });
      }

      const partyType =
        paymentType === "TRANSFER"
          ? "EXPENSE"
          : customer
            ? "CUSTOMER"
            : vendor
              ? "VENDOR"
              : "EXPENSE";

      await postPaymentToLedger(tx, {
        receiptNo: createdPayment.receiptNo,
        paymentId: createdPayment.id,
        type: paymentType,
        partyType,
        partyId: customer?.id || vendor?.id || null,
        partyName: customer?.name || vendor?.name || null,
        amount: paymentAmount,
        currency: paymentCurrency,
        exchangeRate: paymentExchangeRate,
        safeId,
        safeName: safe.name,
        targetSafeId: paymentType === "TRANSFER" ? targetSafeId : null,
        targetSafeName: targetSafe?.name || null,
        expenseChartAccountId: expenseChartAccountId || null,
        expenseAccountName: expenseAccountName || null,
        costCenterId: costCenterId || null,
        description: description || null,
        date: paymentDateValue,
        userId,
      });

      return createdPayment;
    });

    revalidatePath("/admin/cash-management");
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");
    if (customerId) revalidatePath(`/admin/reports/customer/${customerId}`);
    if (vendorId) revalidatePath(`/admin/vendors/${vendorId}`);

    return { success: true, payment: JSON.parse(JSON.stringify(payment)) };
  } catch (error: any) {
    console.error("Error creating payment:", error);
    return { success: false, error: error.message || "فشل إنشاء الحركة النقدية" };
  }
}


export async function registerEmployee(data: any) {
  try {
    const { code, name, password } = data;
    const existingUser = await prisma.user.findUnique({ where: { code } });
    if (existingUser)
      return { success: false, error: "كود الموظف مستخدم بالفعل" };

    const hashedPassword = await bcrypt.hash(password, 10);
    await prisma.user.create({
      data: { code, name, password: hashedPassword, role: "EMPLOYEE" },
    });
    return { success: true };
  } catch (e) {
    return { success: false, error: "حدث خطأ أثناء التسجيل" };
  }
}

export async function getCurrentUser(userId: string) {
  if (!userId) return null;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    return JSON.parse(JSON.stringify(user));
  } catch (error) {
    return null;
  }
}

// ==========================================
// 5. نظام المرتجعات
// ==========================================

export async function getReturnOrders() {
  try {
    const returns = await prisma.returnOrder.findMany({
      include: {
        originalOrder: { include: { customer: true } },
        newOrder: true,
        user: true,
        safe: true,
        items: {
          include: {
            product: true,
            exchangedProduct: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    return JSON.parse(JSON.stringify(returns));
  } catch (error) {
    console.error("Error fetching returns:", error);
    return [];
  }
}

export async function getReturnById(returnId: string) {
  try {
    const returnOrder = await prisma.returnOrder.findUnique({
      where: { id: returnId },
      include: {
        originalOrder: {
          include: {
            customer: true,
            items: { include: { product: true } },
          },
        },
        newOrder: {
          include: { items: { include: { product: true } } },
        },
        user: true,
        safe: true,
        items: {
          include: {
            product: true,
            exchangedProduct: true,
          },
        },
      },
    });
    return JSON.parse(JSON.stringify(returnOrder));
  } catch (error) {
    console.error("Error fetching return:", error);
    return null;
  }
}

async function deleteReturnJournals(tx: any, returnNo: number) {
  await tx.journalEntry.deleteMany({
    where: {
      reference: {
        in: [
          `RET-${returnNo}`,
          `COGS-RET-${returnNo}`,
          `EXCH-${returnNo}`,
          `COGS-EXCH-${returnNo}`,
          `EXCH-PAY-${returnNo}`,
        ],
      },
    },
  });
}

function revalidateReturnPaths(customerId?: string | null) {
  revalidatePath("/orders/list");
  revalidatePath("/admin/returns");
  revalidatePath("/admin/products");
  revalidatePath("/admin/warehouses");
  revalidatePath("/admin/cash-management");
  revalidatePath("/admin/chart-of-accounts");
  revalidatePath("/admin/journal-entries");
  revalidatePath("/admin/reports/financial");
  if (customerId) revalidatePath(`/admin/reports/customer/${customerId}`);
}

export async function createReturnOrder(data: any, userId: string) {
  const {
    originalOrderId,
    type,
    reason,
    items,
    exchangeItems,
    refundMethod,
    safeId,
    warehouseId,
    notes,
  } = data;

  if (!userId) {
    return { success: false, error: "المستخدم غير مسجل الدخول" };
  }

  if (!originalOrderId) {
    return { success: false, error: "الأوردر الأصلي غير محدد" };
  }

  if (!items || items.length === 0) {
    return { success: false, error: "يجب اختيار صنف واحد على الأقل للمرتجع" };
  }

  if (type === "EXCHANGE" && (!exchangeItems || exchangeItems.length === 0)) {
    return { success: false, error: "يجب اختيار صنف بديل واحد على الأقل للاستبدال" };
  }

  if (type !== "EXCHANGE" && refundMethod === "CASH" && !safeId) {
    return { success: false, error: "يرجى اختيار الخزنة للاسترداد النقدي" };
  }

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const originalOrder = await tx.order.findUnique({
          where: { id: originalOrderId },
          include: {
            customer: true,
            items: { include: { product: true } },
          },
        });

        if (!originalOrder) {
          throw new Error("الأوردر الأصلي غير موجود");
        }

        const targetWarehouseId = warehouseId || originalOrder.warehouseId || null;
        if (!targetWarehouseId) {
          throw new Error("يرجى تحديد المخزن المستلم للبضاعة المرتجعة");
        }

        const [warehouse, safe, oldOrderJournal] = await Promise.all([
          tx.warehouse.findUnique({ where: { id: targetWarehouseId } }),
          safeId
            ? tx.safe.findUnique({
                where: { id: safeId },
                select: { id: true, name: true },
              })
            : Promise.resolve(null),
          tx.journalEntry.findFirst({
            where: { reference: `ORD-${originalOrder.orderNo}` },
            include: { lines: true },
          }),
        ]);

        if (!warehouse) throw new Error("المخزن المستلم غير موجود");
        if (safeId && !safe) throw new Error("الخزنة المختارة غير موجودة");

        const currency = originalOrder.currency || "EGP";
        const exchangeRate =
          currency === "EGP"
            ? 1
            : oldOrderJournal?.lines.find(
                (line) => line.currency === currency && line.exchangeRate > 0
              )?.exchangeRate || 0;

        if (currency !== "EGP" && exchangeRate <= 0) {
          throw new Error(
            "لا يمكن ترحيل مرتجع بعملة أجنبية من غير سعر صرف معروف للأوردر الأصلي."
          );
        }

        const originalItemsMap = new Map(
          originalOrder.items.map((item) => [item.id, item])
        );

        // Aggregate requested quantities and validate cumulative returns.
        const requestedByOrderItem = new Map<string, number>();
        for (const item of items) {
          const quantity = Number(item.quantity) || 0;
          if (quantity <= 0) throw new Error("كمية المرتجع يجب أن تكون أكبر من صفر");
          if (!originalItemsMap.has(item.orderItemId)) {
            throw new Error("أحد الأصناف غير موجود في الأوردر الأصلي");
          }
          requestedByOrderItem.set(
            item.orderItemId,
            (requestedByOrderItem.get(item.orderItemId) || 0) + quantity
          );
        }

        const previousReturns = await tx.returnItem.findMany({
          where: {
            orderItemId: { in: Array.from(requestedByOrderItem.keys()) },
            returnOrder: { status: { not: "CANCELLED" } },
          },
          select: { orderItemId: true, quantity: true },
        });

        const previouslyReturned = new Map<string, number>();
        for (const previous of previousReturns) {
          previouslyReturned.set(
            previous.orderItemId,
            (previouslyReturned.get(previous.orderItemId) || 0) + previous.quantity
          );
        }

        let totalRefund = 0;
        let returnedCogs = 0;
        const normalizedReturnItems: any[] = [];

        for (const [orderItemId, quantity] of requestedByOrderItem.entries()) {
          const orderItem = originalItemsMap.get(orderItemId)!;
          const alreadyReturned = previouslyReturned.get(orderItemId) || 0;

          if (alreadyReturned + quantity > orderItem.quantity) {
            throw new Error(
              `الكمية المرتجعة للصنف ${orderItem.product.modelNo} تتجاوز المتبقي من الكمية الأصلية`
            );
          }

          const netUnitPrice = roundMoney2(
            orderItem.price * (1 - (orderItem.discountPercent || 0) / 100)
          );
          const refundAmount = roundMoney2(quantity * netUnitPrice);

          totalRefund += refundAmount;
          returnedCogs += quantity * (Number(orderItem.product.cost) || 0);
          normalizedReturnItems.push({
            orderItemId,
            productId: orderItem.productId,
            quantity,
            unitPrice: netUnitPrice,
            refundAmount,
          });
        }

        totalRefund = roundMoney2(totalRefund);
        returnedCogs = roundMoney2(returnedCogs);

        // Normalize and validate exchange items.
        const normalizedExchangeItems: any[] = [];
        let totalExchange = 0;
        let exchangeCogs = 0;

        if (type === "EXCHANGE") {
          const exchangeByProduct = new Map<string, any>();
          for (const item of exchangeItems) {
            const quantity = Number(item.quantity) || 0;
            const price = Number(item.price) || 0;
            if (!item.productId || quantity <= 0 || price < 0) {
              throw new Error("بيانات أحد الأصناف البديلة غير صحيحة");
            }
            const key = `${item.productId}|${roundMoney2(price).toFixed(2)}`;
            if (exchangeByProduct.has(key)) {
              exchangeByProduct.get(key).quantity += quantity;
            } else {
              exchangeByProduct.set(key, {
                productId: item.productId,
                quantity,
                price: roundMoney2(price),
              });
            }
          }

          const exchangeProducts = await tx.product.findMany({
            where: {
              id: {
                in: Array.from(exchangeByProduct.values()).map(
                  (item) => item.productId
                ),
              },
            },
          });
          const exchangeProductMap = new Map(
            exchangeProducts.map((product) => [product.id, product])
          );

          for (const item of exchangeByProduct.values()) {
            const product = exchangeProductMap.get(item.productId);
            if (!product) throw new Error("أحد الأصناف البديلة غير موجود");
            if (product.status !== "OPEN" && product.currentStock < item.quantity) {
              throw new Error(
                `الكمية غير متاحة للصنف البديل ${product.modelNo} - لون: ${product.color}`
              );
            }
            totalExchange += item.quantity * item.price;
            exchangeCogs += item.quantity * (Number(product.cost) || 0);
            normalizedExchangeItems.push(item);
          }

          totalExchange = roundMoney2(totalExchange);
          exchangeCogs = roundMoney2(exchangeCogs);
        }

        const exchangeDifference =
          type === "EXCHANGE" ? roundMoney2(totalExchange - totalRefund) : 0;
        const returnDate = new Date();

        // Create the exchange order as an operational document. Its sale is
        // posted through EXCH journals below; Phase 2 blocks editing or
        // deleting it while the return is linked.
        let newOrderId: string | null = null;
        if (type === "EXCHANGE") {
          const newOrder = await tx.order.create({
            data: {
              userId,
              customerId: originalOrder.customerId,
              warehouseId: targetWarehouseId,
              totalAmount: totalExchange,
              deposit: 0,
              discount: 0,
              currency,
              safeId: null,
              notes: `أوردر استبدال من المرتجع - أوردر أصلي #${originalOrder.orderNo}`,
              createdAt: returnDate,
            },
          });

          await tx.orderItem.createMany({
            data: normalizedExchangeItems.map((item) => ({
              orderId: newOrder.id,
              productId: item.productId,
              quantity: item.quantity,
              price: item.price,
              discountPercent: 0,
            })),
          });

          newOrderId = newOrder.id;
        }

        const returnOrder = await tx.returnOrder.create({
          data: {
            originalOrderId,
            type,
            reason,
            date: returnDate,
            totalRefund: type === "EXCHANGE" ? 0 : totalRefund,
            depositRefunded: 0,
            exchangeAmount: type === "EXCHANGE" ? exchangeDifference : 0,
            refundMethod: type === "EXCHANGE" ? "CREDIT" : refundMethod || "CASH",
            safeId: safeId || null,
            warehouseId: targetWarehouseId,
            newOrderId,
            status: "COMPLETED",
            userId,
            notes,
            items: {
              create: normalizedReturnItems.map((item) => ({
                orderItemId: item.orderItemId,
                productId: item.productId,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                refundAmount: item.refundAmount,
                exchangedProductId: null,
                exchangedQty: 0,
                exchangedPrice: 0,
              })),
            },
          },
        });

        // Restore returned stock to general and warehouse stock.
        for (const item of normalizedReturnItems) {
          await tx.product.update({
            where: { id: item.productId },
            data: { currentStock: { increment: item.quantity } },
          });
          await adjustWarehouseStock(
            tx,
            targetWarehouseId,
            item.productId,
            item.quantity
          );
        }

        // Deduct exchange stock from general and warehouse stock.
        for (const item of normalizedExchangeItems) {
          await tx.product.update({
            where: { id: item.productId },
            data: { currentStock: { decrement: item.quantity } },
          });
          await adjustWarehouseStock(
            tx,
            targetWarehouseId,
            item.productId,
            -item.quantity
          );
        }

        // Cash payment documents.
        if (type !== "EXCHANGE" && refundMethod === "CASH" && totalRefund > 0) {
          await tx.payment.create({
            data: {
              type: "OUT",
              amount: totalRefund,
              currency,
              safeId,
              userId,
              customerId: originalOrder.customerId,
              description: `استرداد مرتجع #${returnOrder.returnNo} للأوردر #${originalOrder.orderNo}`,
              createdAt: returnDate,
            },
          });
        }

        if (type === "EXCHANGE" && exchangeDifference !== 0 && safeId) {
          await tx.payment.create({
            data: {
              type: exchangeDifference > 0 ? "IN" : "OUT",
              amount: Math.abs(exchangeDifference),
              currency,
              safeId,
              userId,
              customerId: originalOrder.customerId,
              description:
                exchangeDifference > 0
                  ? `فرق استبدال مرتجع #${returnOrder.returnNo} - أوردر #${originalOrder.orderNo}`
                  : `استرداد فرق استبدال مرتجع #${returnOrder.returnNo} - أوردر #${originalOrder.orderNo}`,
              createdAt: returnDate,
            },
          });
        }

        // Post return, returned COGS, exchange sale/COGS, and cash difference.
        await postSalesReturnToLedger(tx, {
          returnNo: returnOrder.returnNo,
          returnId: returnOrder.id,
          customerId: originalOrder.customerId,
          customerName: originalOrder.customer.name,
          refundAmount: totalRefund,
          isCash: type !== "EXCHANGE" && refundMethod === "CASH",
          safeId: type !== "EXCHANGE" && refundMethod === "CASH" ? safeId : null,
          safeName: safe?.name,
          cogsAmount: returnedCogs,
          currency,
          exchangeRate,
          date: returnDate,
          userId,
        });

        if (type === "EXCHANGE") {
          await postExchangeSaleToLedger(tx, {
            returnNo: returnOrder.returnNo,
            returnId: returnOrder.id,
            customerId: originalOrder.customerId,
            customerName: originalOrder.customer.name,
            exchangeAmount: totalExchange,
            cogsAmount: exchangeCogs,
            currency,
            exchangeRate,
            date: returnDate,
            userId,
          });

          if (exchangeDifference !== 0 && safeId) {
            await postExchangeDifferenceToLedger(tx, {
              returnNo: returnOrder.returnNo,
              returnId: returnOrder.id,
              customerId: originalOrder.customerId,
              customerName: originalOrder.customer.name,
              safeId,
              safeName: safe?.name,
              differenceAmount: exchangeDifference,
              currency,
              exchangeRate,
              date: returnDate,
              userId,
            });
          }
        }

        if (type === "FULL") {
          await tx.order.update({
            where: { id: originalOrderId },
            data: {
              notes: `${originalOrder.notes || ""}\n[مرتجع كامل #${returnOrder.returnNo}]`,
            },
          });
        }

        return returnOrder;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    const originalOrder = await prisma.order.findUnique({
      where: { id: originalOrderId },
      select: { customerId: true },
    });
    revalidateReturnPaths(originalOrder?.customerId);

    return {
      success: true,
      data: JSON.parse(JSON.stringify(result)),
    };
  } catch (error: any) {
    console.error("Error creating return:", error);
    return {
      success: false,
      error: error.message || "فشل إنشاء المرتجع",
    };
  }
}

export async function cancelReturnOrder(returnId: string) {
  try {
    const cancelled = await prisma.$transaction(
      async (tx) => {
        const returnOrder = await tx.returnOrder.findUnique({
          where: { id: returnId },
          include: {
            items: true,
            originalOrder: true,
            newOrder: { include: { items: true } },
          },
        });

        if (!returnOrder) {
          throw new Error("المرتجع غير موجود");
        }

        if (returnOrder.status === "CANCELLED") {
          throw new Error("المرتجع ملغي بالفعل");
        }

        const warehouseId =
          returnOrder.warehouseId || returnOrder.originalOrder.warehouseId || null;

        // Reverse returned stock.
        for (const item of returnOrder.items) {
          await tx.product.update({
            where: { id: item.productId },
            data: { currentStock: { decrement: item.quantity } },
          });
          await adjustWarehouseStock(tx, warehouseId, item.productId, -item.quantity);

          // Unified returns may store exchange data on return items.
          if (item.exchangedProductId && item.exchangedQty > 0) {
            await tx.product.update({
              where: { id: item.exchangedProductId },
              data: { currentStock: { increment: item.exchangedQty } },
            });
            await adjustWarehouseStock(
              tx,
              warehouseId,
              item.exchangedProductId,
              item.exchangedQty
            );
          }
        }

        // Reverse exchange-order stock, then remove the exchange order.
        if (returnOrder.newOrder) {
          for (const item of returnOrder.newOrder.items) {
            await tx.product.update({
              where: { id: item.productId },
              data: { currentStock: { increment: item.quantity } },
            });
            await adjustWarehouseStock(
              tx,
              returnOrder.newOrder.warehouseId || warehouseId,
              item.productId,
              item.quantity
            );
          }
        }

        // Delete cash refund / exchange-difference payment documents.
        await tx.payment.deleteMany({
          where: {
            description: { contains: `مرتجع #${returnOrder.returnNo}` },
            type: { in: ["IN", "OUT"] },
          },
        });

        // Delete return and exchange journals.
        await deleteReturnJournals(tx, returnOrder.returnNo);

        const exchangeOrderId = returnOrder.newOrderId;
        await tx.returnOrder.update({
          where: { id: returnId },
          data: { status: "CANCELLED", newOrderId: null },
        });

        if (exchangeOrderId) {
          await tx.orderItem.deleteMany({ where: { orderId: exchangeOrderId } });
          await tx.order.delete({ where: { id: exchangeOrderId } });
        }

        return returnOrder;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    revalidateReturnPaths(cancelled.originalOrder.customerId);
    return { success: true };
  } catch (error: any) {
    console.error("Error cancelling return:", error);
    return {
      success: false,
      error: error.message || "فشل إلغاء المرتجع",
    };
  }
}

export async function updateReturnOrder(
  returnId: string,
  data: { reason?: string; notes?: string; items?: any[] }
) {
  try {
    const { reason, notes, items: newItems } = data;

    if (!returnId) {
      return { success: false, error: "لم يتم تحديد المرتجع" };
    }

    const updated = await prisma.$transaction(
      async (tx) => {
        const returnOrder = await tx.returnOrder.findUnique({
          where: { id: returnId },
          include: {
            items: { include: { product: true } },
            originalOrder: { include: { customer: true } },
            safe: true,
          },
        });

        if (!returnOrder) throw new Error("لم يتم العثور على المرتجع.");
        if (returnOrder.status === "CANCELLED") {
          throw new Error("لا يمكن تعديل مرتجع ملغي.");
        }
        if (returnOrder.type === "EXCHANGE") {
          throw new Error(
            "تعديل مرتجعات الاستبدال غير مدعوم. ألغِ الاستبدال وأعد إنشاءه بالقيم الصحيحة."
          );
        }

        const warehouseId =
          returnOrder.warehouseId || returnOrder.originalOrder.warehouseId || null;
        if (!warehouseId) {
          throw new Error("المخزن المستلم للمرتجع غير محدد.");
        }

        const currency = returnOrder.originalOrder.currency || "EGP";
        const oldOrderJournal = await tx.journalEntry.findFirst({
          where: { reference: `ORD-${returnOrder.originalOrder.orderNo}` },
          include: { lines: true },
        });
        const exchangeRate =
          currency === "EGP"
            ? 1
            : oldOrderJournal?.lines.find(
                (line) => line.currency === currency && line.exchangeRate > 0
              )?.exchangeRate || 0;

        if (currency !== "EGP" && exchangeRate <= 0) {
          throw new Error(
            "لا يمكن ترحيل مرتجع بعملة أجنبية من غير سعر صرف معروف للأوردر الأصلي."
          );
        }

        const oldItemsMap = new Map(returnOrder.items.map((item) => [item.id, item]));
        const newItemsFromClient = newItems || [];

        // Validate cumulative returned quantities excluding this return.
        const requestedByOrderItem = new Map<string, number>();
        for (const item of newItemsFromClient) {
          const quantity = Number(item.quantity) || 0;
          if (quantity <= 0) throw new Error("كمية المرتجع يجب أن تكون أكبر من صفر");
          requestedByOrderItem.set(
            item.orderItemId,
            (requestedByOrderItem.get(item.orderItemId) || 0) + quantity
          );
        }

        const otherReturns = await tx.returnItem.findMany({
          where: {
            orderItemId: { in: Array.from(requestedByOrderItem.keys()) },
            returnOrderId: { not: returnId },
            returnOrder: { status: { not: "CANCELLED" } },
          },
          select: { orderItemId: true, quantity: true },
        });
        const returnedElsewhere = new Map<string, number>();
        for (const item of otherReturns) {
          returnedElsewhere.set(
            item.orderItemId,
            (returnedElsewhere.get(item.orderItemId) || 0) + item.quantity
          );
        }

        let finalTotalRefund = 0;
        let finalReturnedCogs = 0;
        const normalizedItems: any[] = [];

        for (const newItem of newItemsFromClient) {
          const originalOrderItem = await tx.orderItem.findUnique({
            where: { id: newItem.orderItemId },
            include: { product: true },
          });

          if (!originalOrderItem || originalOrderItem.orderId !== returnOrder.originalOrderId) {
            throw new Error("أحد الأصناف غير موجود في الفاتورة الأصلية.");
          }

          const requestedTotal = requestedByOrderItem.get(newItem.orderItemId) || 0;
          const elsewhere = returnedElsewhere.get(newItem.orderItemId) || 0;
          if (elsewhere + requestedTotal > originalOrderItem.quantity) {
            throw new Error(
              `كمية الصنف ${originalOrderItem.product.modelNo} تتجاوز المتبقي من الكمية المشتراة.`
            );
          }

          const quantity = Number(newItem.quantity) || 0;
          const netUnitPrice = roundMoney2(
            originalOrderItem.price *
              (1 - (originalOrderItem.discountPercent || 0) / 100)
          );
          const refundAmount = roundMoney2(quantity * netUnitPrice);

          finalTotalRefund += refundAmount;
          finalReturnedCogs += quantity * (Number(originalOrderItem.product.cost) || 0);
          normalizedItems.push({
            ...newItem,
            quantity,
            productId: originalOrderItem.productId,
            unitPrice: netUnitPrice,
            refundAmount,
          });
        }

        finalTotalRefund = roundMoney2(finalTotalRefund);
        finalReturnedCogs = roundMoney2(finalReturnedCogs);

        const newItemIds = new Set(
          normalizedItems
            .map((item) => item.id)
            .filter((id) => id && !String(id).startsWith("new-"))
        );
        const itemsToDelete = returnOrder.items.filter(
          (oldItem) => !newItemIds.has(oldItem.id)
        );

        for (const item of itemsToDelete) {
          await tx.product.update({
            where: { id: item.productId },
            data: { currentStock: { decrement: item.quantity } },
          });
          await adjustWarehouseStock(tx, warehouseId, item.productId, -item.quantity);
          await tx.returnItem.delete({ where: { id: item.id } });
        }

        for (const newItem of normalizedItems) {
          if (newItem.id && !String(newItem.id).startsWith("new-")) {
            const oldItem = oldItemsMap.get(newItem.id);
            if (!oldItem) throw new Error("أحد أصناف المرتجع غير موجود.");

            const quantityDifference = newItem.quantity - oldItem.quantity;
            if (quantityDifference !== 0) {
              await tx.product.update({
                where: { id: oldItem.productId },
                data: { currentStock: { increment: quantityDifference } },
              });
              await adjustWarehouseStock(
                tx,
                warehouseId,
                oldItem.productId,
                quantityDifference
              );
            }

            await tx.returnItem.update({
              where: { id: oldItem.id },
              data: {
                quantity: newItem.quantity,
                unitPrice: newItem.unitPrice,
                refundAmount: newItem.refundAmount,
              },
            });
          } else {
            await tx.product.update({
              where: { id: newItem.productId },
              data: { currentStock: { increment: newItem.quantity } },
            });
            await adjustWarehouseStock(
              tx,
              warehouseId,
              newItem.productId,
              newItem.quantity
            );

            await tx.returnItem.create({
              data: {
                returnOrderId: returnId,
                orderItemId: newItem.orderItemId,
                productId: newItem.productId,
                quantity: newItem.quantity,
                unitPrice: newItem.unitPrice,
                refundAmount: newItem.refundAmount,
              },
            });
          }
        }

        await tx.returnOrder.update({
          where: { id: returnId },
          data: {
            reason,
            notes,
            totalRefund: finalTotalRefund,
            warehouseId,
          },
        });

        // Replace the cash refund document when refund is cash.
        const paymentDescription = `استرداد مرتجع #${returnOrder.returnNo} للأوردر #${returnOrder.originalOrder.orderNo}`;
        const existingPayment = await tx.payment.findFirst({
          where: { description: paymentDescription, type: "OUT" },
        });

        if (returnOrder.refundMethod === "CASH" && finalTotalRefund > 0) {
          if (!returnOrder.safeId) {
            throw new Error("خزنة الاسترداد غير محددة لهذا المرتجع.");
          }
          if (existingPayment) {
            await tx.payment.update({
              where: { id: existingPayment.id },
              data: {
                amount: finalTotalRefund,
                currency,
                safeId: returnOrder.safeId,
                customerId: returnOrder.originalOrder.customerId,
              },
            });
          } else {
            await tx.payment.create({
              data: {
                type: "OUT",
                amount: finalTotalRefund,
                currency,
                safeId: returnOrder.safeId,
                userId: returnOrder.userId,
                customerId: returnOrder.originalOrder.customerId,
                description: paymentDescription,
                createdAt: returnOrder.date,
              },
            });
          }
        } else if (existingPayment) {
          await tx.payment.delete({ where: { id: existingPayment.id } });
        }

        // Repost return journals with the updated values.
        await deleteReturnJournals(tx, returnOrder.returnNo);
        await postSalesReturnToLedger(tx, {
          returnNo: returnOrder.returnNo,
          returnId: returnOrder.id,
          customerId: returnOrder.originalOrder.customerId,
          customerName: returnOrder.originalOrder.customer.name,
          refundAmount: finalTotalRefund,
          isCash: returnOrder.refundMethod === "CASH",
          safeId: returnOrder.refundMethod === "CASH" ? returnOrder.safeId : null,
          safeName: returnOrder.safe?.name,
          cogsAmount: finalReturnedCogs,
          currency,
          exchangeRate,
          date: returnOrder.date,
          userId: returnOrder.userId,
        });

        return returnOrder;
      },
      {
        maxWait: 15000,
        timeout: 90000,
      }
    );

    revalidateReturnPaths(updated.originalOrder.customerId);
    revalidatePath(`/admin/returns/${returnId}/edit`);
    return { success: true };
  } catch (error: any) {
    console.error("Error updating return order:", error);
    return { success: false, error: error.message || "فشل تحديث المرتجع" };
  }
}


// ==========================================
// 6. تقرير دفتر الأستاذ للعميل
// ==========================================

export async function getCustomerLedger(customerId: string) {
  if (!customerId) return { success: false, error: 'العميل غير موجود' };

  try {
    // 1. جلب بيانات العميل
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
    });

    if (!customer) {
      return { success: false, error: 'العميل غير موجود' };
    }

    // 2. جلب كل الأوردرات
    const orders = await prisma.order.findMany({
      where: { customerId },
      include: {
        items: {
          include: { product: true },
        },
        user: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // ✅ 3. جلب كل المرتجعات (كامل - جزئي - استبدال)
    const returns = await prisma.returnOrder.findMany({
      where: {
        originalOrder: {
          customerId: customerId  // ✅ نجيب المرتجعات لكل أوردرات العميل
        }
      },
      include: {
        originalOrder: true,
        newOrder: true,
        items: {
          include: {
            product: true,
            exchangedProduct: true,
          },
        },
        user: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 4. جلب كل حركات النقدية
    const payments = await prisma.payment.findMany({
      where: { customerId },
      include: {
        safe: true,
        user: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 5. تجميع كل الحركات في قائمة واحدة مرتبة بالتاريخ
    const transactions: any[] = [];

    // إضافة الأوردرات
    orders.forEach(order => {
      transactions.push({
        type: 'ORDER',
        date: order.createdAt,
        reference: `أوردر #${order.orderNo}`,
        description: `أوردر مبيعات - ${order.items.length} صنف`,
        debit: order.totalAmount,
        credit: 0,
        orderId: order.id,
        details: order.items.map(item => ({
          modelNo: item.product.modelNo,
          color: item.product.color,
          quantity: item.quantity,
          price: item.price,
          total: item.quantity * item.price,
        })),
        user: order.user?.name || 'غير معروف',
      });
    });

    // إضافة المرتجعات
    returns.forEach(ret => {
      const typeLabel = ret.type === 'FULL' ? 'مرتجع كامل' : 
                       ret.type === 'PARTIAL' ? 'مرتجع جزئي' : 'استبدال';
      
      const totalReturnValue = ret.items.reduce((sum, item) => sum + item.refundAmount, 0);

      transactions.push({
        type: 'RETURN',
        date: ret.createdAt,
        reference: `مرتجع #${ret.returnNo}`,
        description: `${typeLabel} - أوردر #${ret.originalOrder.orderNo}`,
        debit: 0,
        credit: totalReturnValue,
        returnId: ret.id,
        details: ret.items.map(item => ({
          modelNo: item.product.modelNo,
          color: item.product.color,
          quantity: item.quantity,
          price: item.unitPrice,
          total: item.refundAmount,
          exchangedProduct: item.exchangedProduct ? {
            modelNo: item.exchangedProduct.modelNo,
            color: item.exchangedProduct.color,
            quantity: item.exchangedQty,
            price: item.exchangedPrice,
          } : null,
        })),
        user: ret.user?.name || 'غير معروف',
      });
    });

    // إضافة حركات النقدية
    payments.forEach(payment => {
      let debit = 0;
      let credit = 0;
      let reference = '';

      if (payment.type === 'IN') {
        credit = payment.amount;
        reference = 'سند قبض';
      } else if (payment.type === 'OUT') {
        debit = payment.amount;
        reference = 'سند صرف';
      } else if (payment.type === 'PAYMENT_COLLECTION') {
        credit = payment.amount;
        reference = 'سند تحصيل';
      }

      transactions.push({
        type: 'PAYMENT',
        date: payment.createdAt,
        reference,
        description: payment.description || 'حركة نقدية',
        debit,
        credit,
        paymentId: payment.id,
        details: [],
        user: payment.user?.name || 'غير معروف',
        safe: payment.safe?.name || 'غير محدد',
      });
    });

    // ترتيب الحركات بالتاريخ
    transactions.sort((a, b) => 
      new Date(a.date).getTime() - new Date(b.date).getTime()
    );

    // 6. حساب الرصيد التراكمي
    let runningBalance = 0;
    const transactionsWithBalance = transactions.map(t => {
      runningBalance += (t.debit - t.credit);
      return { ...t, balance: runningBalance };
    });

    // 7. الحسابات الإجمالية
    const summary = {
      totalOrders: orders.length,
      totalOrdersAmount: orders.reduce((sum, o) => sum + o.totalAmount, 0),
      totalDeposits: payments
        .filter(p => p.type === 'PAYMENT_COLLECTION')
        .reduce((sum, p) => sum + p.amount, 0),
      totalReturns: returns.length,
      totalReturnsAmount: returns.reduce((sum, r) => sum + r.totalRefund, 0),
      totalPaymentsIn: payments
        .filter(p => p.type === 'IN' || p.type === 'PAYMENT_COLlection')
        .reduce((sum, p) => sum + p.amount, 0),
      totalPaymentsOut: payments
        .filter(p => p.type === 'OUT')
        .reduce((sum, p) => sum + p.amount, 0),
      currentBalance: runningBalance,
    };

    return {
      success: true,
      data: {
        customer,
        transactions: JSON.parse(JSON.stringify(transactionsWithBalance)),
        summary,
      },
    };
  } catch (error: any) {
    console.error('Error in getCustomerLedger:', error);
    return { success: false, error: error.message || 'فشل جلب البيانات' };
  }
}
// ========================================
// ملخص اليوم
// ========================================
export async function getSummaryByDateRange(startDate?: string, endDate?: string) {
  try {
    let start, end;

    if (startDate && endDate) {
      start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
    } else {
      start = new Date();
      start.setHours(0, 0, 0, 0);
      end = new Date();
      end.setHours(23, 59, 59, 999);
    }

    // 1. Fetch data in parallel within the date range
    const [orders, payments, returns] = await Promise.all([
      prisma.order.findMany({
        where: { createdAt: { gte: start, lt: end } },
        include: {
          customer: true,
          items: { include: { product: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.payment.findMany({
        where: { createdAt: { gte: start, lt: end } },
        include: { safe: true, customer: true, vendor: true },
        orderBy: { createdAt: "desc" },
      }),
      prisma.returnOrder.findMany({
        where: {
          createdAt: { gte: start, lt: end },
          status: "COMPLETED",
        },
        include: {
          originalOrder: { include: { customer: true } },
          items: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    // NEW: Create a map of payments for each order
    const paymentsByOrderNo: { [key: number]: any[] } = {};
    payments.forEach((p) => {
      // We are interested in payments collected for an order
      if (p.type === 'PAYMENT_COLLECTION' && p.description) {
        const match = p.description.match(/#(\d+)/);
        if (match && match[1]) {
          const orderNo = parseInt(match[1], 10);
          if (!paymentsByOrderNo[orderNo]) {
            paymentsByOrderNo[orderNo] = [];
          }
          paymentsByOrderNo[orderNo].push({
            amount: p.amount,
            safe: p.safe?.name || 'غير محدد',
          });
        }
      }
    });

    // 2. Process Orders (with payment details)
    const ordersByCustomer: any = {};
    const totalOrdersAmount = orders.reduce((sum, order) => {
      const customerName = order.customer?.name || "عميل نقدي";
      if (!ordersByCustomer[customerName]) {
        ordersByCustomer[customerName] = { count: 0, total: 0, orders: [] };
      }
      ordersByCustomer[customerName].count += 1;
      ordersByCustomer[customerName].total += order.totalAmount;

      // Get payments for this specific order using the map
      const orderPayments = paymentsByOrderNo[order.orderNo] || [];

      ordersByCustomer[customerName].orders.push({
        id: order.id,
        orderNo: order.orderNo,
        total: order.totalAmount,
        time: order.createdAt,
        payments: orderPayments, // Attach payment details
      });
      return sum + order.totalAmount;
    }, 0);


    // 3. Process Payments (including refunds)
    const paymentsBySafe: any = {};
    let totalPaymentsIn = 0;
    let totalPaymentsOut_General = 0;
    let totalPaymentsOut_Refunds = 0;
    let totalPaymentsCollection = 0;

    payments.forEach((p) => {
      const safeName = p.safe?.name || "بدون خزنة";
      if (!paymentsBySafe[safeName]) {
        paymentsBySafe[safeName] = { in: 0, out: 0, collection: 0, refund: 0, count: 0 };
      }
      paymentsBySafe[safeName].count += 1;

      if (p.type === "IN") {
        paymentsBySafe[safeName].in += p.amount;
        totalPaymentsIn += p.amount;
      } else if (p.type === "OUT") {
        if (p.description?.includes("استرداد")) {
          paymentsBySafe[safeName].refund += p.amount;
          totalPaymentsOut_Refunds += p.amount;
        } else {
          paymentsBySafe[safeName].out += p.amount;
          totalPaymentsOut_General += p.amount;
        }
      } else if (p.type === "PAYMENT_COLLECTION") {
        paymentsBySafe[safeName].collection += p.amount;
        totalPaymentsCollection += p.amount;
      }
    });

    // 4. Process Returns
    const returnsByCustomer: any = {};
    const totalItemsReturnedValue = returns.reduce((sum, ret) => {
      const customerName = ret.originalOrder.customer?.name || "عميل نقدي";
      if (!returnsByCustomer[customerName]) {
        returnsByCustomer[customerName] = { count: 0, totalValue: 0, returns: [] };
      }
      const returnValue = ret.items.reduce((s, i) => s + i.refundAmount, 0);
      returnsByCustomer[customerName].count += 1;
      returnsByCustomer[customerName].totalValue += returnValue;
      returnsByCustomer[customerName].returns.push({
        id: ret.id,
        returnNo: ret.returnNo,
        value: returnValue,
        type: ret.type,
        time: ret.createdAt,
      });
      return sum + returnValue;
    }, 0);

    // 5. Process Sold Products
    const productsByVendor: any = {};
    const totalItemsSold = orders.reduce((sum, order) => {
        order.items.forEach((item) => {
            const vendorName = item.product?.vendor || "غير محدد";
            const key = vendorName;
            if (!productsByVendor[key]) {
                productsByVendor[key] = { quantity: 0, revenue: 0, models: new Set() };
            }
            productsByVendor[key].quantity += item.quantity;
            productsByVendor[key].revenue += item.quantity * item.price;
            productsByVendor[key].models.add(item.product.modelNo);
        });
        return sum + order.items.reduce((s, i) => s + i.quantity, 0);
    }, 0);

    const vendorsSummary = Object.entries(productsByVendor).map(([vendor, data]: [string, any]) => ({
        vendor,
        quantity: data.quantity,
        revenue: data.revenue,
        models: data.models.size,
    }));

    // 6. Final Calculations
    const netCash = totalPaymentsIn + totalPaymentsCollection - (totalPaymentsOut_General + totalPaymentsOut_Refunds);
    const totalRevenue = totalOrdersAmount - totalItemsReturnedValue;

    return {
      success: true,
      data: {
        dateRange: { 
            start: start.toISOString().split('T')[0], 
            end: end.toISOString().split('T')[0] 
        },
        orders: {
          total: totalOrdersAmount,
          count: orders.length,
          byCustomer: ordersByCustomer,
        },
        returns: {
          totalValue: totalItemsReturnedValue,
          totalCashRefund: totalPaymentsOut_Refunds,
          count: returns.length,
          byCustomer: returnsByCustomer,
        },
        payments: {
          totalIn: totalPaymentsIn,
          totalOut: totalPaymentsOut_General,
          totalOutRefunds: totalPaymentsOut_Refunds,
          totalCollection: totalPaymentsCollection,
          net: netCash,
          bySafe: paymentsBySafe,
        },
        products: {
          totalQuantity: totalItemsSold,
          totalRevenue: totalRevenue, // Net revenue
          byVendor: vendorsSummary,
        },
      },
    };
  } catch (error: any) {
    console.error("Error in getSummaryByDateRange:", error);
    return { success: false, error: error.message };
  }
}

// ==========================================
// 7. إدارة الموظفين والرواتب
// ==========================================

export async function getEmployees() {
  try {
    const employees = await prisma.employee.findMany({
      include: {
        _count: {
          select: { transactions: true },
        },
      },
      orderBy: { name: "asc" },
    });
    return { success: true, data: JSON.parse(JSON.stringify(employees)) };
  } catch (error: any) {
    console.error("Error fetching employees:", error);
    return { success: false, error: error.message };
  }
}

export async function addEmployee(data: { name: string; phone?: string; defaultSalary?: number }) {
  try {
    const { name, phone, defaultSalary } = data;
    if (!name) {
      return { success: false, error: "اسم الموظف مطلوب." };
    }
    const employee = await prisma.employee.create({
      data: {
        name,
        phone,
        defaultSalary: defaultSalary || 0,
      },
    });
    revalidatePath("/admin/employees");
    return { success: true, data: JSON.parse(JSON.stringify(employee)) };
  } catch (error: any) {
    console.error("Error adding employee:", error);
    if (error.code === 'P2002') {
        return { success: false, error: "يوجد موظف بنفس الاسم بالفعل." };
    }
    return { success: false, error: error.message };
  }
}

export async function updateEmployee(id: string, data: { name?: string; phone?: string; defaultSalary?: number }) {
  try {
    const { name, phone, defaultSalary } = data;
    const employee = await prisma.employee.update({
      where: { id },
      data: {
        name,
        phone,
        defaultSalary,
      },
    });
    revalidatePath("/admin/employees");
    revalidatePath(`/admin/employees/${id}/ledger`);
    return { success: true, data: JSON.parse(JSON.stringify(employee)) };
  } catch (error: any) {
    console.error("Error updating employee:", error);
    return { success: false, error: error.message };
  }
}

export async function createEmployeePayment(
  data: {
    employeeId: string;
    amount: number;
    description: string;
    safeId: string;
    transactionDate: Date;
  },
  createdById: string
) {
  const { employeeId, amount, description, safeId, transactionDate } = data;
  const paymentAmount = roundMoney2(Math.abs(Number(amount) || 0));

  if (!employeeId || paymentAmount <= 0 || !safeId || !createdById) {
    return { success: false, error: "بيانات غير مكتملة." };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const [employee, safe, balanceAggregate] = await Promise.all([
        tx.employee.findUnique({ where: { id: employeeId } }),
        tx.safe.findUnique({ where: { id: safeId }, select: { id: true, name: true } }),
        tx.employeeTransaction.aggregate({
          where: { employeeId },
          _sum: { amount: true },
        }),
      ]);

      if (!employee) throw new Error("الموظف غير موجود.");
      if (!safe) throw new Error("الخزنة غير موجودة.");

      const date = transactionDate ? new Date(transactionDate) : new Date();
      const currentBalance = roundMoney2(balanceAggregate._sum.amount || 0);
      const payableAmount = roundMoney2(
        Math.min(Math.max(currentBalance, 0), paymentAmount)
      );
      const advanceAmount = roundMoney2(paymentAmount - payableAmount);
      const paymentDescription = description || `صرف للموظف: ${employee.name}`;

      const transaction = await tx.employeeTransaction.create({
        data: {
          employeeId,
          amount: -paymentAmount,
          description: paymentDescription,
          safeId,
          createdById,
          transactionDate: date,
        },
      });

      const payment = await tx.payment.create({
        data: {
          type: "OUT",
          amount: paymentAmount,
          currency: "EGP",
          safeId,
          userId: createdById,
          description: `صرف للموظف: ${paymentDescription}`,
          createdAt: date,
        },
      });

      await postEmployeePaymentToLedger(tx, {
        receiptNo: payment.receiptNo,
        paymentId: payment.id,
        employeeId,
        employeeName: employee.name,
        amount: paymentAmount,
        payableAmount,
        advanceAmount,
        safeId,
        safeName: safe.name,
        description: paymentDescription,
        date,
        userId: createdById,
      });

      return transaction;
    });

    revalidatePath("/admin/employees");
    revalidatePath(`/admin/employees/${employeeId}/ledger`);
    revalidatePath("/admin/cash-management");
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");

    return { success: true, data: JSON.parse(JSON.stringify(result)) };
  } catch (error: any) {
    console.error("Error creating employee payment:", error);
    return { success: false, error: error.message || "فشل صرف مبلغ الموظف" };
  }
}

export async function createSalaryCredit(
  data: {
    employeeId: string;
    amount: number;
    description: string;
    transactionDate: Date;
  },
  createdById: string
) {
  const { employeeId, amount, description, transactionDate } = data;
  const salaryAmount = roundMoney2(Math.abs(Number(amount) || 0));

  if (!employeeId || salaryAmount <= 0 || !createdById) {
    return { success: false, error: "بيانات غير مكتملة." };
  }

  try {
    const transaction = await prisma.$transaction(async (tx) => {
      const employee = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!employee) throw new Error("الموظف غير موجود.");

      const date = transactionDate ? new Date(transactionDate) : new Date();
      const salaryDescription = description || `استحقاق راتب: ${employee.name}`;

      const createdTransaction = await tx.employeeTransaction.create({
        data: {
          employeeId,
          amount: salaryAmount,
          description: salaryDescription,
          createdById,
          transactionDate: date,
          safeId: null,
        },
      });

      await postSalaryAccrualToLedger(tx, {
        employeeId,
        employeeName: employee.name,
        amount: salaryAmount,
        description: salaryDescription,
        date,
        userId: createdById,
        reference: `SAL-${createdTransaction.id}`,
      });

      return createdTransaction;
    });

    revalidatePath("/admin/employees");
    revalidatePath(`/admin/employees/${employeeId}/ledger`);
    revalidatePath("/admin/chart-of-accounts");
    revalidatePath("/admin/journal-entries");
    revalidatePath("/admin/reports/financial");

    return { success: true, data: JSON.parse(JSON.stringify(transaction)) };
  } catch (error: any) {
    console.error("Error creating salary credit:", error);
    return { success: false, error: error.message || "فشل تسجيل استحقاق الراتب" };
  }
}


export async function getEmployeeLedger(employeeId: string) {
  if (!employeeId) return { success: false, error: 'لم يتم تحديد الموظف' };

  try {
    const employee = await prisma.employee.findUnique({
      where: { id: employeeId },
    });

    if (!employee) {
      return { success: false, error: 'الموظف غير موجود' };
    }

    const transactions = await prisma.employeeTransaction.findMany({
      where: { employeeId },
      include: {
        safe: true,
        createdBy: true,
      },
      orderBy: { transactionDate: 'asc' },
    });

    let runningBalance = 0;
    const transactionsWithBalance = transactions.map(t => {
      runningBalance += t.amount;
      return { ...t, balance: runningBalance };
    });
    
    const summary = {
      totalCredit: transactions.filter(t => t.amount > 0).reduce((sum, t) => sum + t.amount, 0),
      totalDebit: transactions.filter(t => t.amount < 0).reduce((sum, t) => sum + t.amount, 0),
      currentBalance: runningBalance
    };

    return {
      success: true,
      data: {
        employee: JSON.parse(JSON.stringify(employee)),
        transactions: JSON.parse(JSON.stringify(transactionsWithBalance.reverse())),
        summary,
      },
    };
  } catch (error: any) {
    console.error('Error in getEmployeeLedger:', error);
    return { success: false, error: error.message || 'فشل جلب البيانات' };
  }
}
